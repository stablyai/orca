import { afterEach, expect, it } from 'vitest'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimePtyController } from '../../runtime/terminal/lifecycle/runtime-pty-controller-contract'
import { movePtyToWindow } from './delivery/pty-window-holder'
import {
  createFakeProvider,
  driveWrite,
  FakeIpcSurface,
  FakeWindow
} from './delivery/pty-window-holder-test-harness'
import { ptySizes } from './delivery/visibility-state'
import { createDesktopPtyIpc } from './lazy-pty-ipc'
import {
  ptyIncarnationById,
  ptyOwnership,
  setAdoptedPtyOwnership
} from './provider/ownership-state'
import { getLocalPtyProvider, setLocalPtyProvider } from './provider/registry'
import { setPtyHostBindings } from './pty-host-bindings'
import { disposePtyIpc } from './register-handlers'

const original = getLocalPtyProvider()
const id = 'local-lazy'

async function attach() {
  const main = new FakeWindow()
  const popout = new FakeWindow()
  const ipc = new FakeIpcSurface()
  const { provider, writes } = createFakeProvider()
  setLocalPtyProvider(provider)
  setAdoptedPtyOwnership(id)
  setPtyHostBindings({ ipc })
  let controller!: RuntimePtyController
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the controller, desktop input and resize surfaces are exercised.
  const runtime = {
    setPtyController(value: RuntimePtyController) {
      controller = value
    },
    getDriver: () => ({ kind: 'desktop' }),
    noteRemoteDesktopHostInput() {},
    isResizeSuppressed: () => false,
    onExternalPtyResize() {}
  } as unknown as OrcaRuntimeService
  await createDesktopPtyIpc(() => null).attachWindow(main.asDelivery(), { runtime })
  const write = (window: FakeWindow, data: string) =>
    ipc.invokeFrom(window.webContents, 'pty:writeAccepted', driveWrite(id, data))
  return { main, popout, ipc, write, controller, writes, provider }
}

afterEach(() => {
  disposePtyIpc()
  setLocalPtyProvider(original)
  setPtyHostBindings({})
  ptyOwnership.delete(id)
  ptyIncarnationById.delete(id)
  ptySizes.delete(id)
})

it('orders input from both sides of a move by the holder at receipt, including runtime input', async () => {
  const { main, popout, ipc, write, controller, writes } = await attach()
  const held: boolean[] = []
  const first = write(main, 'a')
  const unauthorized = write(popout, 'unauthorized')
  ipc.emitFrom(main.webContents, 'pty:write', driveWrite(id, 'b'))
  movePtyToWindow(id, popout.asDelivery(), {
    heldInput: [{ data: 'c', inputKind: 'driving', onSettled: (ok) => held.push(ok) }]
  })
  expect(controller.write(id, '\r', 'driving')).toBe(true)
  const last = write(popout, 'd')
  expect(await Promise.all([first, unauthorized, last])).toEqual([true, false, true])
  expect(held).toEqual([true])
  expect(writes.map((entry) => entry.data)).toEqual(['a', 'b', 'c', '\r', 'd'])
})

it('refuses all queued input when a different shell takes over the same ID', async () => {
  const { main, popout, write, controller, writes } = await attach()
  const held: boolean[] = []
  ptyIncarnationById.set(id, 'first')
  const originalWrite = write(main, 'a')
  movePtyToWindow(id, popout.asDelivery(), {
    heldInput: [{ data: 'b', inputKind: 'launch', onSettled: (ok) => held.push(ok) }]
  })
  const settled = controller.writeWithSettlement!(id, 'c', 'driving')
  ptyIncarnationById.set(id, 'replacement')
  expect(await originalWrite).toBe(false)
  expect(await settled).toEqual({ outcome: 'refused', reason: 'provider_unavailable' })
  expect(held).toEqual([false])
  expect(writes).toEqual([])
})

it('keeps an asynchronous provider settlement ahead of subsequent writes across publication', async () => {
  const { main, write, controller, writes, provider } = await attach()
  const result = Promise.withResolvers<{ outcome: 'accepted' }>()
  const started = Promise.withResolvers<void>()
  provider.writeWithSettlement = () => {
    started.resolve()
    return result.promise
  }
  const settled = controller.writeWithSettlement!(id, 'first', 'driving')
  await started.promise
  const second = write(main, 'second')
  expect(writes).toEqual([])
  result.resolve({ outcome: 'accepted' })
  expect(await settled).toEqual({ outcome: 'accepted' })
  expect(await second).toBe(true)
  expect(writes).toEqual([{ id, data: 'second' }])
})

it('reads the preceding resize during first dispatch without replaying pre-navigation readiness', async () => {
  const { main, ipc } = await attach()
  const sender = main.webContents
  const size = () => ipc.invokeFrom(sender, 'pty:getSize', { id })
  expect(await size()).toBeNull()
  ipc.emitFrom(sender, 'pty:resize', { id, cols: 110, rows: 39 })
  ipc.emitFrom(sender, 'pty:rendererDispatcherReady')
  sender.emit('did-start-navigation', { isMainFrame: true, isSameDocument: false })
  expect(await size()).toEqual({ cols: 110, rows: 39 })
  expect(await ipc.invokeFrom(sender, 'pty:getRendererDeliveryDebugSnapshot')).toMatchObject({
    rendererPtyDispatcherReady: false,
    rendererInFlightChars: 0
  })
})
