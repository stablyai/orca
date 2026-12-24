import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type { NativeImage } from 'electron'
import { afterEach, expect, it, vi } from 'vitest'
import { MacMenuBarTray } from './mac-menu-bar-tray'

class Helper extends EventEmitter {
  pid = 321
  exitCode: number | null = null
  signalCode: string | null = null
  stdin = new PassThrough()
  stdout = new PassThrough()
  stderr = new PassThrough()
  states: { id: number; snapshot: { tooltip: string } }[] = []
  constructor() {
    super()
    this.stdin.on('data', (data: Buffer) => {
      for (const line of data.toString().split('\n').filter(Boolean)) {
        const message = JSON.parse(line)
        if (message.type === 'state') {
          this.states.push(message)
        }
      }
    })
  }
  send(message: unknown): void {
    this.stdout.write(`${JSON.stringify(message)}\n`)
  }
}
const helpers = vi.hoisted((): Helper[] => [])
vi.mock('electron', () => ({
  app: { isPackaged: true, on: vi.fn(), off: vi.fn() },
  powerMonitor: { on: vi.fn(), off: vi.fn() }
}))
vi.mock('./mac-menu-bar-child', () => ({
  spawnMenuBarChild: () => {
    const helper = new Helper()
    helpers.push(helper)
    return helper
  },
  killMenuBarChild: (helper: Helper) => {
    helper.signalCode = 'SIGKILL'
    helper.emit('exit', null, 'SIGKILL')
  }
}))

const encodes = { count: 0 }
function icon(name: string): NativeImage {
  const image = {
    getScaleFactors: () => [1, 2],
    toPNG: ({ scaleFactor }: { scaleFactor: number }) => {
      encodes.count++
      return Buffer.from(`${name}@${scaleFactor}`)
    },
    isTemplateImage: () => true
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the image supplies every NativeImage operation used by the snapshot publisher.
  return image as unknown as NativeImage
}
const settle = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) {
    await Promise.resolve()
  }
}

let tray: MacMenuBarTray | undefined
afterEach(async () => {
  await tray?.destroy()
  helpers.length = 0
})

it('encodes and sends one completed state per change, and nothing for updates held by an open menu', async () => {
  const plain = icon('plain')
  const attention = icon('attention')
  tray = new MacMenuBarTray(plain)
  tray.setToolTip('Orca')
  tray.setMenu([{ id: 'open', label: 'Open Orca' }])
  await settle()
  const helper = helpers[0]
  helper.send({ type: 'ready' })
  await settle()
  const apply = async (): Promise<void> => {
    helper.send({ type: 'applied', id: helper.states.at(-1)?.id })
    await settle()
  }
  await apply()
  const count = () => ({ encodes: encodes.count, sends: helper.states.length })
  let before = count()

  // Attention: image then tooltip, as system-tray applies it.
  tray.setImage(attention)
  tray.setToolTip('Orca - agent finished')
  await settle()
  expect(count()).toEqual({ encodes: before.encodes + 2, sends: before.sends + 1 })
  await apply()

  // Language: menu, image, then tooltip; the image is unchanged, so it is not encoded again.
  before = count()
  tray.setMenu([{ id: 'open', label: 'Abrir Orca' }])
  tray.setImage(attention)
  tray.setToolTip('Orca - agent finished')
  await settle()
  expect(count()).toEqual({ encodes: before.encodes, sends: before.sends + 1 })
  await apply()

  // A state equal to the one shown is not sent.
  before = count()
  tray.setImage(attention)
  await settle()
  expect(count()).toEqual(before)

  // An open menu holds the next update; later changes are not encoded until it closes.
  tray.setImage(plain)
  await settle()
  helper.send({ type: 'deferred', id: helper.states.at(-1)?.id })
  await settle()
  before = count()
  for (let i = 0; i < 750; i++) {
    tray.setImage(i % 2 ? attention : plain)
    tray.setToolTip(`burst ${i}`)
    await settle()
  }
  expect(count()).toEqual(before)
  await apply()
  expect(count()).toEqual({ encodes: before.encodes + 2, sends: before.sends + 1 })
  expect(helper.states.at(-1)?.snapshot.tooltip).toBe('burst 749')
})

it('routes clicks on an open menu to the displayed row target even after a newer snapshot reorders positional IDs', async () => {
  const plain = icon('plain')
  tray = new MacMenuBarTray(plain)
  const clickUnreadA = vi.fn()
  const clickUnreadB = vi.fn()
  const clickWorkingA = vi.fn()
  const clickWorkingB = vi.fn()

  tray.setMenu([
    { id: 'unread:0', label: 'Session A', click: clickUnreadA },
    { id: 'working:0', label: 'Worker A', click: clickWorkingA },
    { id: 'open', label: 'Open Orca' }
  ])
  await settle()
  const helper = helpers[0]
  helper.send({ type: 'ready' })
  await settle()
  helper.send({ type: 'applied', id: helper.states.at(-1)?.id })
  await settle()

  // Menu opens on Session A / Worker A; a snapshot refresh puts B at index 0 and is deferred by the helper.
  tray.setMenu([
    { id: 'unread:0', label: 'Session B', click: clickUnreadB },
    { id: 'working:0', label: 'Worker B', click: clickWorkingB },
    { id: 'open', label: 'Open Orca' }
  ])
  await settle()
  const deferredId = helper.states.at(-1)?.id
  helper.send({ type: 'deferred', id: deferredId })
  await settle()

  // User clicks displayed rows before the deferred snapshot applies: must invoke A's callbacks, not B's.
  helper.send({ type: 'action', sequence: 1, action: 'unread:0' })
  helper.send({ type: 'action', sequence: 2, action: 'working:0' })
  await settle()
  expect(clickUnreadA).toHaveBeenCalledTimes(1)
  expect(clickUnreadB).not.toHaveBeenCalled()
  expect(clickWorkingA).toHaveBeenCalledTimes(1)
  expect(clickWorkingB).not.toHaveBeenCalled()

  // Once the menu closes and the deferred snapshot applies, clicks resolve to B.
  helper.send({ type: 'applying', id: deferredId })
  helper.send({ type: 'applied', id: deferredId })
  await settle()
  helper.send({ type: 'action', sequence: 3, action: 'unread:0' })
  await settle()
  expect(clickUnreadB).toHaveBeenCalledTimes(1)
})

it('does not deduplicate or rebind an open menu when equal-label activity rows reorder to different targets', async () => {
  const plain = icon('plain')
  tray = new MacMenuBarTray(plain)
  const clickA = vi.fn()
  const clickB = vi.fn()

  // Two distinct sessions share the exact same formatted label; targetIdentity distinguishes them.
  tray.setMenu([
    { id: 'unread:0', label: 'Home · Done', targetIdentity: 'sess-A', click: clickA },
    { id: 'unread:1', label: 'Home · Done', targetIdentity: 'sess-B', click: clickB },
    { id: 'open', label: 'Open Orca' }
  ])
  await settle()
  const helper = helpers[0]
  helper.send({ type: 'ready' })
  await settle()
  helper.send({ type: 'applied', id: helper.states.at(-1)?.id })
  await settle()

  const sendsBeforeDup = helper.states.length
  // Identical labels AND identical target identities still deduplicate without an IPC write.
  tray.setMenu([
    { id: 'unread:0', label: 'Home · Done', targetIdentity: 'sess-A', click: clickA },
    { id: 'unread:1', label: 'Home · Done', targetIdentity: 'sess-B', click: clickB },
    { id: 'open', label: 'Open Orca' }
  ])
  await settle()
  expect(helper.states.length).toBe(sendsBeforeDup)

  // Reordering B ahead of A keeps the exact same serialized JSON menu, but targetSignature changes.
  tray.setMenu([
    { id: 'unread:0', label: 'Home · Done', targetIdentity: 'sess-B', click: clickB },
    { id: 'unread:1', label: 'Home · Done', targetIdentity: 'sess-A', click: clickA },
    { id: 'open', label: 'Open Orca' }
  ])
  await settle()
  expect(helper.states.length).toBe(sendsBeforeDup + 1)

  const reorderedId = helper.states.at(-1)?.id
  helper.send({ type: 'deferred', id: reorderedId })
  await settle()

  // While the old menu stays open, unread:0 must still route to A rather than being rebound to B.
  helper.send({ type: 'action', sequence: 1, action: 'unread:0' })
  await settle()
  expect(clickA).toHaveBeenCalledTimes(1)
  expect(clickB).not.toHaveBeenCalled()

  // Only after the helper applies the reordered snapshot does unread:0 route to B.
  helper.send({ type: 'applying', id: reorderedId })
  helper.send({ type: 'applied', id: reorderedId })
  await settle()
  helper.send({ type: 'action', sequence: 2, action: 'unread:0' })
  await settle()
  expect(clickB).toHaveBeenCalledTimes(1)
})
