import { EventEmitter } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ webContents: { fromId: () => null } }))

afterEach(() => vi.useRealTimers())

const { attachGrabExecutionTransport } = await import('./testing/grab-execution-transport-fixture')
const { executeGrabScript } = await import('./grab-guest-execution')
const { BrowserGrabSessionController } = await import('./browser-grab-session-controller')

/** Each arm script returns its own picker control; tearing a picker down ends a wait running on it. */
function pickerPage() {
  const tornDown: string[] = []
  let finishHeldArm: () => void = () => {}
  const held = new Promise<void>((resolve) => {
    finishHeldArm = resolve
  })
  const guest = attachGrabExecutionTransport(
    Object.assign(new EventEmitter(), {
      id: 3,
      isDestroyed: () => false,
      executeJavaScript: async (code: string) => {
        if (code === 'held-replacement') {
          await held
        }
        let endWait: (value: unknown) => void = () => {}
        return (action: string) => {
          if (action === 'awaitClick') {
            return new Promise((resolve) => {
              endWait = resolve
            })
          }
          if (action === 'teardown') {
            tornDown.push(code)
            endWait({ __orcaCancelled: true })
          }
          return true
        }
      }
    })
  )
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the controller and execution lane use only the transport, id, isDestroyed and events above.
  return { guest: guest as unknown as Electron.WebContents, tornDown, finishHeldArm }
}

it("a wait ended by its picker's replacement leaves the replacement picker live", async () => {
  const { guest, tornDown } = pickerPage()
  await expect(executeGrabScript(guest, 'first', { overlayControl: true })).resolves.toBe(true)
  const wait = new BrowserGrabSessionController().awaitGrabSelection('page', 'op', guest)
  await new Promise((resolve) => setTimeout(resolve, 0))

  // The renderer rearms while the wait is outstanding; the page swaps pickers and the old wait ends.
  await expect(executeGrabScript(guest, 'replacement', { overlayControl: true })).resolves.toBe(
    true
  )
  await expect(wait).resolves.toMatchObject({ kind: 'cancelled' })
  await new Promise((resolve) => setTimeout(resolve, 0))

  expect(tornDown).toEqual(['first'])
})

it('a wait timeout leaves a replacement picker that is still arming', async () => {
  vi.useFakeTimers()
  const { guest, tornDown, finishHeldArm } = pickerPage()
  await expect(executeGrabScript(guest, 'first', { overlayControl: true })).resolves.toBe(true)
  const wait = new BrowserGrabSessionController().awaitGrabSelection('page', 'op', guest)
  // The replacement starts arming just before the wait times out, inside its own 2s arm limit.
  await vi.advanceTimersByTimeAsync(119_000)
  const replacement = executeGrabScript(guest, 'held-replacement', { overlayControl: true })
  await vi.advanceTimersByTimeAsync(0)

  await vi.advanceTimersByTimeAsync(1_000)
  await expect(wait).resolves.toMatchObject({ kind: 'cancelled', reason: 'timeout' })
  finishHeldArm()
  await expect(replacement).resolves.toBe(true)
  await vi.advanceTimersByTimeAsync(0)

  expect(tornDown).not.toContain('held-replacement')
})
