import { describe, expect, it } from 'vitest'
import { setupCompletionMarkerPrefix } from '../../../../shared/agent-launch/startup/setup-completion-marker'
import { TerminalRunFactsRegister } from '../../terminal/lifecycle/terminal-run-facts'
import { SetupTabAutoClose, type SetupTabAutoCloseHost } from './setup-tab-auto-close'

const TOKEN = 'token-1'
const done = (status: number, token = TOKEN): string =>
  `\n${setupCompletionMarkerPrefix(token)}${status}\n`

function fixture(overrides: Partial<SetupTabAutoCloseHost> = {}) {
  const subscribers = new Map<string, Set<(data: string) => void>>()
  // The `listeners` view: one entry per watched PTY, fanning a chunk out to every subscriber.
  const listeners = {
    get: (ptyId: string) => {
      const group = subscribers.get(ptyId)
      return group && ((data: string) => [...group].forEach((listener) => listener(data)))
    },
    has: (ptyId: string) => subscribers.has(ptyId)
  }
  const closed: string[] = []
  const inputListeners: ((ptyId: string) => void)[] = []
  const host: SetupTabAutoCloseHost = {
    isEnabled: () => true,
    subscribeToData: (ptyId, listener) => {
      const group = subscribers.get(ptyId) ?? new Set()
      group.add(listener)
      subscribers.set(ptyId, group)
      return () => {
        group.delete(listener)
        if (group.size === 0) {
          subscribers.delete(ptyId)
        }
      }
    },
    readRecentOutput: () => undefined,
    hasUserDrivenInput: () => false,
    isFreshProcess: () => true,
    onUserInput: (listener) => inputListeners.push(listener),
    closeSetupTab: async (ptyId) => {
      closed.push(ptyId)
    },
    ...overrides
  }
  return {
    owner: new SetupTabAutoClose(host),
    listeners,
    closed,
    typeInto: (ptyId: string) => inputListeners.forEach((listener) => listener(ptyId))
  }
}

describe('SetupTabAutoClose', () => {
  it('closes once setup prints exit 0, and stops watching', () => {
    const { owner, listeners, closed } = fixture()
    owner.arm('pty', TOKEN)
    listeners.get('pty')?.('installing…')
    expect(closed).toEqual([])
    listeners.get('pty')?.(done(0))
    expect(closed).toEqual(['pty'])
    expect(listeners.has('pty')).toBe(false)
  })

  it('finds a completion line printed before it armed', () => {
    const { owner, closed } = fixture({ readRecentOutput: () => `log${done(0)}` })
    owner.arm('pty', TOKEN)
    expect(closed).toEqual(['pty'])
  })

  it.each([1, 130])('keeps the tab after exit %i', (status) => {
    const { owner, listeners, closed } = fixture()
    owner.arm('pty', TOKEN)
    listeners.get('pty')?.(done(status))
    expect(closed).toEqual([])
  })

  it('stops watching the moment the user types, so a later exit 0 keeps the tab', () => {
    const { owner, listeners, closed, typeInto } = fixture()
    owner.arm('pty', TOKEN)
    typeInto('pty')
    expect(listeners.has('pty')).toBe(false)
    expect(closed).toEqual([])
  })

  it('keeps the tab when input is already on record at completion', () => {
    const { owner, listeners, closed } = fixture({ hasUserDrivenInput: () => true })
    owner.arm('pty', TOKEN)
    listeners.get('pty')?.(done(0))
    expect(closed).toEqual([])
  })

  it('keeps the tab when the setting went off mid-setup, and never arms when off', () => {
    let enabled = true
    const { owner, listeners, closed } = fixture({ isEnabled: () => enabled })
    owner.arm('pty', TOKEN)
    enabled = false
    listeners.get('pty')?.(done(0))
    expect(closed).toEqual([])
    owner.arm('other', TOKEN)
    expect(listeners.has('other')).toBe(false)
  })

  it('reports a succeeded setup by handle even when the user typed, for a later waiter', () => {
    const succeeded: string[] = []
    const { owner, listeners, closed } = fixture({ hasUserDrivenInput: () => true })
    owner.arm('pty', TOKEN, { handle: 'term_1', onSucceeded: (handle) => succeeded.push(handle) })
    listeners.get('pty')?.(done(0))
    expect(succeeded).toEqual(['term_1'])
    expect(closed).toEqual([])
  })

  it('closes the fresh PTY that prints a handed-out token, and only that one', () => {
    const { owner, listeners, closed } = fixture()
    owner.expect('wt', TOKEN)
    owner.adoptRegisteredPty('shell', 'wt')
    owner.adoptRegisteredPty('setup', 'wt')
    owner.adoptRegisteredPty('elsewhere', 'other-wt')
    expect(listeners.has('elsewhere')).toBe(false)
    listeners.get('shell')?.(done(0, 'someone-elses-token'))
    expect(closed).toEqual([])
    listeners.get('setup')?.(done(0))
    expect(closed).toEqual(['setup'])
    // The token is spent: a later PTY in the workspace is not adopted.
    owner.adoptRegisteredPty('later', 'wt')
    expect(listeners.has('later')).toBe(false)
  })

  it('adopts nothing when no token was handed out or the setting is off', () => {
    const { owner, listeners } = fixture({ isEnabled: () => false })
    owner.expect('wt', TOKEN)
    owner.adoptRegisteredPty('pty', 'wt')
    expect(listeners.has('pty')).toBe(false)
  })

  it('stops watching an exited PTY', () => {
    const { owner, listeners } = fixture()
    owner.arm('pty', TOKEN)
    owner.forget('pty')
    expect(listeners.has('pty')).toBe(false)
  })

  it('adopts a PTY main started, but not a reattached or cold-restored one', () => {
    const facts = new TerminalRunFactsRegister()
    facts.recordSpawnCommit({ id: 'started', incarnationId: 'i1' })
    facts.recordSpawnCommit({ id: 'reattached', incarnationId: 'i2', isReattach: true })
    facts.recordSpawnCommit({ id: 'restored', incarnationId: 'i3', coldRestore: {} })
    const { owner, listeners, closed } = fixture({
      isFreshProcess: (ptyId) => facts.read(ptyId, undefined).freshSpawn
    })
    owner.expect('wt', TOKEN)
    for (const ptyId of ['reattached', 'restored', 'started']) {
      owner.adoptRegisteredPty(ptyId, 'wt')
      listeners.get(ptyId)?.(done(0))
    }
    // The token survives the refusals and goes to the process main started.
    expect(closed).toEqual(['started'])
  })

  it('closes a fast expected Setup whose marker arrived before spawn commit, while ignoring reattached output', () => {
    const facts = new TerminalRunFactsRegister()
    const { owner, closed } = fixture({
      readRecentOutput: () => `done${done(0)}`,
      isFreshProcess: (ptyId) => facts.read(ptyId, undefined).freshSpawn
    })
    owner.expect('wt', TOKEN)
    // Reattached terminal already holds an old marker before its spawn commit arrives.
    owner.adoptRegisteredPty('reattached', 'wt')
    facts.recordSpawnCommit({ id: 'reattached', incarnationId: 'i1', isReattach: true })
    owner.noteSpawnCommitted('reattached')
    expect(closed).toEqual([])
    // Fast local Setup prints its marker before publishCommittedPtySpawn records freshSpawn.
    owner.adoptRegisteredPty('fast-setup', 'wt')
    expect(closed).toEqual([])
    facts.recordSpawnCommit({ id: 'fast-setup', incarnationId: 'i2' })
    owner.noteSpawnCommitted('fast-setup')
    expect(closed).toEqual(['fast-setup'])
  })

  it('closes a PTY watched twice only once', () => {
    const { owner, listeners, closed } = fixture()
    owner.expect('wt', TOKEN)
    owner.adoptRegisteredPty('pty', 'wt')
    owner.arm('pty', TOKEN)
    listeners.get('pty')?.(done(0))
    expect(closed).toEqual(['pty'])
  })
})
