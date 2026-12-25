import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

const emit = vi.hoisted(() => vi.fn())
vi.mock('../api-runtime/browser-extension-api-host', () => ({
  emitBrowserExtensionEvent: emit,
  holdBrowserExtensionWorker: () => () => {}
}))
vi.mock('../../guest-lifecycle/manager/registration/browser-guest-discard-protection', () => ({
  invalidateBrowserGuestDiscardProtection: () => {}
}))

import {
  createDebuggerAttachment,
  detachDebuggerAttachment,
  findDebuggerAttachment
} from './browser-extension-debugger-sessions'

const OTHER = 'b'.repeat(32)
const unloadedExtensions = new Set<string>()
const extensionsBus = Object.assign(new EventEmitter(), {
  getExtension: (id: string) => (unloadedExtensions.has(id) ? null : { id })
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the unload listener and getExtension are used.
const session = { extensions: extensionsBus } as unknown as Electron.Session

function fakePage() {
  const page = { url: 'https://example.com/', destroyed: false }
  let attached = false
  let sessions = 0
  const dbg = Object.assign(new EventEmitter(), {
    isAttached: () => attached,
    attach: () => {
      attached = true
    },
    detach: () => {
      attached = false
    },
    sendCommand: vi.fn(
      async (method: string, _params?: unknown, _sessionId?: string): Promise<unknown> => {
        if (method === 'Target.getTargetInfo') {
          return { targetInfo: { targetId: 'page', url: page.url } }
        }
        return method === 'Target.attachToTarget' ? { sessionId: `session-${++sessions}` } : {}
      }
    )
  })
  const contents = Object.assign(new EventEmitter(), {
    debugger: dbg,
    get session() {
      if (page.destroyed) {
        throw new TypeError('Object has been destroyed')
      }
      return session
    },
    isDestroyed: () => page.destroyed,
    getURL: () => page.url
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these members are read.
  return { dbg, page, contents: contents as unknown as Electron.WebContents }
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the id is read.
const extension = (id: string) => ({ id }) as Electron.Extension

it('gives each extension only its own events and holds the debugger until the last detaches', async () => {
  emit.mockClear()
  const { dbg, contents } = fakePage()
  await createDebuggerAttachment(extension('one'), session, contents, { tabId: 1 })
  await createDebuggerAttachment(extension('two'), session, contents, { tabId: 1 })
  expect(await createDebuggerAttachment(extension('one'), session, contents, { tabId: 1 })).toBe(
    false
  )

  dbg.emit('message', {}, 'Page.loadEventFired', {}, 'session-2')
  dbg.emit('message', {}, 'Page.loadEventFired', {}, '')
  dbg.emit('message', {}, 'Page.loadEventFired', {}, 'orca-frame-session')
  expect(emit.mock.calls.map((call) => [call[0].extensionId, call[2]])).toEqual([
    ['two', 'onEvent']
  ])

  await detachDebuggerAttachment('one', contents)
  expect(dbg.isAttached()).toBe(true)
  await detachDebuggerAttachment('two', contents)
  expect(dbg.isAttached()).toBe(false)
  expect(dbg.listenerCount('message')).toBe(0)
})

it('drops an unloaded extension safely even across destroyed pages and reports a closed tab', async () => {
  emit.mockClear()
  const destroyedPage = fakePage()
  await createDebuggerAttachment(extension('one'), session, destroyedPage.contents, { tabId: 20 })
  destroyedPage.page.destroyed = true

  const { dbg, contents } = fakePage()
  await createDebuggerAttachment(extension('one'), session, contents, { tabId: 2 })
  await createDebuggerAttachment(extension('two'), session, contents, { tabId: 2 })

  session.extensions.emit('extension-unloaded', {}, extension('one'))
  expect(findDebuggerAttachment('one', contents)).toBeNull()
  dbg.emit('detach', {}, 'target closed')
  expect(findDebuggerAttachment('two', contents)).toBeNull()
  expect(emit.mock.calls.map((call) => [call[0].extensionId, call[2], call[3][1]])).toEqual([
    ['two', 'onDetach', 'target_closed']
  ])
})

it('sends no event from a page the extension may not see and detaches', async () => {
  emit.mockClear()
  const { dbg, page, contents } = fakePage()
  await createDebuggerAttachment(extension('one'), session, contents, { tabId: 3 })
  const sessionId = findDebuggerAttachment('one', contents)!.sessionId

  // A navigation that started before the attach, so only its events give it away.
  page.url = 'file:///etc/passwd'
  dbg.emit('message', {}, 'Runtime.consoleAPICalled', {}, sessionId)
  expect(findDebuggerAttachment('one', contents)).toBeNull()
  expect(emit.mock.calls.map((call) => call[2])).toEqual(['onDetach'])
})

it('suspends child events during async subframe revalidation and serializes replacement attach after held-input cleanup', async () => {
  emit.mockClear()
  const { dbg, contents } = fakePage()
  let finishRelease!: () => void
  const releaseGate = new Promise<void>((resolve) => {
    finishRelease = resolve
  })
  const releaseHeldInput = vi.fn(() => releaseGate)
  await createDebuggerAttachment(
    extension('one'),
    session,
    contents,
    { tabId: 4 },
    { releaseHeldInput }
  )
  const attachment = findDebuggerAttachment('one', contents)!
  attachment.heldInputs.set('key:ShiftLeft', {
    method: 'Input.dispatchKeyEvent',
    params: { type: 'keyUp', key: 'Shift', code: 'ShiftLeft' }
  })

  // Empty URL at admission is rejected.
  dbg.emit(
    'message',
    {},
    'Target.attachedToTarget',
    { sessionId: 'child-empty', targetInfo: { targetId: 't-empty', url: '' } },
    attachment.sessionId
  )
  expect(attachment.childSessionIds.has('child-empty')).toBe(false)

  // Admit two cross-site child sessions.
  for (const [sessionId, url] of [
    ['child-bad', 'https://bad.example.com/'],
    ['child-good', 'https://good.example.com/']
  ] as const) {
    dbg.emit(
      'message',
      {},
      'Target.attachedToTarget',
      { sessionId, targetInfo: { targetId: sessionId, url } },
      attachment.sessionId
    )
  }
  expect([...attachment.childSessionIds]).toEqual(['child-bad', 'child-good'])

  // Hold Target.getTargetInfo open during subframe navigation to a blocked URL.
  const targetResolvers = new Map<string, (value: unknown) => void>()
  dbg.sendCommand.mockImplementation(
    (method: string, _params?: unknown, sessionId?: string) =>
      new Promise<unknown>((resolve) => {
        if (method === 'Target.getTargetInfo') {
          if (sessionId) {
            targetResolvers.set(sessionId, resolve)
            return
          }
          resolve({ targetInfo: { targetId: 'page', url: 'https://example.com/' } })
          return
        }
        resolve(method === 'Target.attachToTarget' ? { sessionId: 'session-replacement' } : {})
      })
  )

  emit.mockClear()
  contents.emit(
    'did-frame-navigate',
    {},
    'https://chromewebstore.google.com/detail/x',
    200,
    'OK',
    false
  )
  // Events arriving before Target.getTargetInfo returns must not leak, while buffered child attaches replay membership on flush.
  dbg.emit('message', {}, 'Runtime.consoleAPICalled', { tag: 'blocked-secret' }, 'child-bad')
  dbg.emit(
    'message',
    {},
    'Target.attachedToTarget',
    {
      sessionId: 'grandchild-good',
      targetInfo: { targetId: 't-grandchild', url: 'https://nested.example.com/' }
    },
    'child-good'
  )
  dbg.emit('message', {}, 'Runtime.consoleAPICalled', { tag: 'safe-output' }, 'child-good')
  expect(attachment.childSessionIds.has('grandchild-good')).toBe(false)
  expect(emit).not.toHaveBeenCalled()

  targetResolvers.get('child-bad')!({
    targetInfo: { targetId: 'child-bad', url: `chrome-extension://${OTHER}/secret.html` }
  })
  targetResolvers.get('child-good')!({
    targetInfo: { targetId: 'child-good', url: 'https://good.example.com/' }
  })
  await Promise.resolve()
  await Promise.resolve()

  expect(attachment.childSessionIds.has('child-bad')).toBe(false)
  expect(attachment.childSessionIds.has('child-good')).toBe(true)
  expect(attachment.childSessionIds.has('grandchild-good')).toBe(true)
  expect(attachment.childSessionByTargetId.get('t-grandchild')).toBe('grandchild-good')
  expect(emit.mock.calls.map((call) => [call[3][0].sessionId, call[3][1]])).toEqual([
    ['child-good', 'Target.attachedToTarget'],
    ['child-good', 'Runtime.consoleAPICalled']
  ])

  // Attach a second extension with its own slow held-input gate; a third replacement must wait for both retirements.
  let finishSecondRelease!: () => void
  const secondReleaseGate = new Promise<void>((resolve) => {
    finishSecondRelease = resolve
  })
  await createDebuggerAttachment(
    extension('peer'),
    session,
    contents,
    { tabId: 4 },
    { releaseHeldInput: () => secondReleaseGate }
  )
  findDebuggerAttachment('peer', contents)!.heldInputs.set('key:AltLeft', {
    method: 'Input.dispatchKeyEvent',
    params: { type: 'keyUp', key: 'Alt', code: 'AltLeft' }
  })

  const detachingFirst = detachDebuggerAttachment('one', contents)
  let replacementAttached = false
  const attachingReplacement = createDebuggerAttachment(extension('two'), session, contents, {
    tabId: 4
  }).then((ok) => {
    replacementAttached = ok
  })
  await Promise.resolve()
  const detachingSecond = detachDebuggerAttachment('peer', contents)
  expect(releaseHeldInput).toHaveBeenCalledTimes(1)
  expect(replacementAttached).toBe(false)

  finishRelease()
  await detachingFirst
  await Promise.resolve()
  expect(replacementAttached).toBe(false)
  expect(findDebuggerAttachment('two', contents)).toBeNull()

  finishSecondRelease()
  await Promise.all([detachingSecond, attachingReplacement])
  expect(replacementAttached).toBe(true)
  expect(findDebuggerAttachment('two', contents)?.sessionId).toBe('session-replacement')
  await detachDebuggerAttachment('two', contents)
})

it('skips releasing peer-held inputs, cancels attach if unloaded while waiting, and bounds hung cleanup', async () => {
  const { dbg, contents } = fakePage()
  const releaseA = vi.fn(async () => {})
  const releaseB = vi.fn(async () => {})
  await createDebuggerAttachment(
    extension('peer-a'),
    session,
    contents,
    { tabId: 5 },
    { releaseHeldInput: releaseA }
  )
  await createDebuggerAttachment(
    extension('peer-b'),
    session,
    contents,
    { tabId: 5 },
    { releaseHeldInput: releaseB }
  )
  const sharedRelease = {
    method: 'Input.dispatchMouseEvent',
    releaseButton: 'left',
    params: { type: 'mouseReleased', x: -1, y: -1, button: 'none', buttons: 0, clickCount: 0 }
  }
  findDebuggerAttachment('peer-a', contents)!.heldInputs.set('mouse:left', sharedRelease)
  findDebuggerAttachment('peer-b', contents)!.heldInputs.set('mouse:left', sharedRelease)

  // Peer B still holds mouse:left, so peer A's detach must not release it.
  await detachDebuggerAttachment('peer-a', contents)
  expect(releaseA).not.toHaveBeenCalled()
  await detachDebuggerAttachment('peer-b', contents)
  expect(releaseB).toHaveBeenCalledTimes(1)

  // Unloading a waiting extension cancels its queued attach without leaking a debugger lease.
  let finishBlocker!: () => void
  const blockerGate = new Promise<void>((resolve) => {
    finishBlocker = resolve
  })
  await createDebuggerAttachment(
    extension('blocker'),
    session,
    contents,
    { tabId: 5 },
    { releaseHeldInput: () => blockerGate }
  )
  findDebuggerAttachment('blocker', contents)!.heldInputs.set('mouse:left', sharedRelease)
  const retiringBlocker = detachDebuggerAttachment('blocker', contents)
  const queuedAttach = createDebuggerAttachment(extension('unloading-waiter'), session, contents, {
    tabId: 5
  })
  await Promise.resolve()
  unloadedExtensions.add('unloading-waiter')
  session.extensions.emit('extension-unloaded', {}, extension('unloading-waiter'))
  finishBlocker()
  await retiringBlocker
  await expect(queuedAttach).rejects.toThrow('Cannot access contents of this page')
  unloadedExtensions.delete('unloading-waiter')
  expect(findDebuggerAttachment('unloading-waiter', contents)).toBeNull()
  expect(dbg.isAttached()).toBe(false)

  // A hung release settles at the cleanup deadline so detach and future attaches do not deadlock.
  vi.useFakeTimers()
  try {
    await createDebuggerAttachment(
      extension('hung'),
      session,
      contents,
      { tabId: 5 },
      { releaseHeldInput: () => new Promise(() => {}), releaseTimeoutMs: 200 }
    )
    findDebuggerAttachment('hung', contents)!.heldInputs.set('mouse:left', sharedRelease)
    const hungDetach = detachDebuggerAttachment('hung', contents)
    const afterHungAttach = createDebuggerAttachment(extension('after-hung'), session, contents, {
      tabId: 5
    })
    await vi.advanceTimersByTimeAsync(200)
    await hungDetach
    await expect(afterHungAttach).resolves.toBe(true)
    await detachDebuggerAttachment('after-hung', contents)
    expect(dbg.isAttached()).toBe(false)
  } finally {
    vi.useRealTimers()
  }
})
