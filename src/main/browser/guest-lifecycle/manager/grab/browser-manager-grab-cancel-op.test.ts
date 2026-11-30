import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  BrowserWindow: { fromWebContents: () => null },
  WebContentsView: class {},
  app: { getPath: () => '/downloads' },
  clipboard: { writeText: vi.fn() },
  shell: { openExternal: vi.fn() },
  Menu: { buildFromTemplate: vi.fn() },
  screen: { getCursorScreenPoint: () => ({ x: 0, y: 0 }) },
  webContents: { fromId: () => null }
}))
const keySessions = vi.hoisted((): { stopped: boolean }[] => [])
vi.mock('../../../element-grab/grab-native-key-session', () => ({
  GrabNativeKeySession: class {
    stopped = false
    constructor() {
      keySessions.push(this)
    }
    async setEnabled(): Promise<boolean> {
      return true
    }
    stop(): void {
      this.stopped = true
    }
  }
}))
vi.mock('../../../cdp/input/agent-input-injection', () => ({
  isAgentInjectingKeyboard: () => false,
  recoverBrowserInputGuard: async () => true
}))

const { BrowserManager } = await import('../browser-manager')
const { executeGrabScript } = await import('../../../element-grab/grab-guest-execution')
const { attachGrabExecutionTransport } =
  await import('../../../element-grab/testing/grab-execution-transport-fixture')

/** A page whose picker waits for a click until its overlay is torn down. */
function pickerPage(): Electron.WebContents {
  const guest = attachGrabExecutionTransport(
    Object.assign(new EventEmitter(), {
      id: 9,
      isDestroyed: () => false,
      executeJavaScript: async () => {
        let endWait: (value: unknown) => void = () => {}
        return (action: string) => {
          if (action === 'awaitClick') {
            return new Promise((resolve) => {
              endWait = resolve
            })
          }
          if (action === 'teardown') {
            // The ended wait is reported after the guest answers the arm that replaced its picker.
            setTimeout(() => endWait({ __orcaCancelled: true }), 0)
          }
          return true
        }
      }
    })
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controller and execution lane use only the transport, id, isDestroyed and events above.
  return guest as unknown as Electron.WebContents
}

it('cancelling a superseded op leaves the newer op on the page waiting', async () => {
  const manager = new BrowserManager()
  const guest = pickerPage()
  await executeGrabScript(guest, 'arm', { overlayControl: true })
  const first = manager.awaitGrabSelection('page', 'A', guest)
  await new Promise((resolve) => setTimeout(resolve, 0))
  const second = manager.awaitGrabSelection('page', 'B', guest)
  await new Promise((resolve) => setTimeout(resolve, 0))

  let secondEnded = false
  void second.then(() => (secondEnded = true))

  manager.cancelGrabOp('page', 'user', 'A')
  await new Promise((resolve) => setTimeout(resolve, 0))

  expect(secondEnded).toBe(false)
  manager.cancelGrabOp('page', 'user', 'B')
  await expect(second).resolves.toEqual({ opId: 'B', kind: 'cancelled', reason: 'user' })
  await first
})

it("cancelling an op stops its own keys but not a re-armed picker's keys", async () => {
  const manager = new BrowserManager()
  const guest = pickerPage()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked key session never touches its host.
  const host = { id: 1 } as unknown as Electron.WebContents
  await expect(manager.setGrabMode('page', true, guest, host)).resolves.toBe(true)
  const own = manager.awaitGrabSelection('page', 'A', guest)
  manager.cancelGrabOp('page', 'user', 'A')
  await own
  expect(keySessions[0].stopped).toBe(true)

  await expect(manager.setGrabMode('page', true, guest, host)).resolves.toBe(true)
  const superseded = manager.awaitGrabSelection('page', 'B', guest)
  // Another pane re-arms the page before it registers its own op, then B's client gives up.
  await expect(manager.setGrabMode('page', true, guest, host)).resolves.toBe(true)
  manager.cancelGrabOp('page', 'user', 'B')
  await superseded

  expect(keySessions[2].stopped).toBe(false)
})
