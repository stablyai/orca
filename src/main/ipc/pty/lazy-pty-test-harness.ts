import type { Store } from '../../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { RuntimePtyController } from '../../runtime/terminal/lifecycle/runtime-pty-controller-contract'
import {
  createFakeProvider,
  driveWrite,
  FakeIpcSurface,
  FakeWindow
} from './delivery/pty-window-holder-test-harness'
import {
  activeRendererPtys,
  ptySizes,
  rendererVisibilityKnownPtys,
  visibleRendererPtys
} from './delivery/visibility-state'
import { clearHiddenRendererPtyDeliveryState } from './delivery/pty-hidden-delivery-gate'
import { createDesktopPtyIpc } from './lazy-pty-ipc'
import {
  ptyIncarnationById,
  ptyOwnership,
  setAdoptedPtyOwnership
} from './provider/ownership-state'
import { getLocalPtyProvider, setLocalPtyProvider } from './provider/registry'
import { setPtyHostBindings } from './pty-host-bindings'
import type { PtyIpcSessionOptions } from './session'
import { disposePtyIpc } from './register-handlers'

const original = getLocalPtyProvider()
export const id = 'local-lazy'

export async function attach(options?: PtyIpcSessionOptions, store?: Store) {
  const main = new FakeWindow()
  const popout = new FakeWindow()
  const ipc = new FakeIpcSurface()
  const fake = createFakeProvider()
  const { provider } = fake
  const exits: number[] = []
  const stops = new Set<string>()
  const firstExit = Promise.withResolvers<number>()
  const listeners = new Set<Parameters<typeof provider.onExit>[0]>()
  provider.onExit = (listener) => {
    listeners.add(listener)
    return () => listeners.delete(listener)
  }
  setLocalPtyProvider(provider)
  setAdoptedPtyOwnership(id)
  setPtyHostBindings({
    ipc,
    resolveFullTrustWindowOfSender: (sender) =>
      sender === popout.asDelivery().webContents ? popout.asDelivery() : null
  })
  let controller!: RuntimePtyController
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the controller, desktop input and resize surfaces are exercised.
  const runtime = {
    setPtyController(value: RuntimePtyController) {
      controller = value
    },
    getTerminalAttention: () => ({}),
    ptyRecordOf: () => undefined,
    markPtyStopRequested: (ptyId: string) => stops.add(ptyId),
    clearPtyStopRequest: (ptyId: string) => stops.delete(ptyId),
    onPtyExit(_id: string, code: number) {
      exits.push(code)
      firstExit.resolve(code)
    },
    notePtyDataGap() {},
    getPtyOutputSequence: () => 0,
    hasTerminalViewer: () => false,
    getDriver: () => ({ kind: 'desktop' }),
    noteRemoteDesktopHostInput() {},
    isResizeSuppressed: () => false,
    onExternalPtyResize() {}
  } as unknown as OrcaRuntimeService
  await createDesktopPtyIpc(() => null).attachWindow(main.asDelivery(), { runtime, options, store })
  const write = (window: FakeWindow, data: string) =>
    ipc.invokeFrom(window.webContents, 'pty:writeAccepted', driveWrite(id, data))
  return {
    main,
    popout,
    ipc,
    write,
    controller,
    exits,
    stops,
    firstExit: firstExit.promise,
    listeners,
    ...fake
  }
}

export function cleanup(): void {
  disposePtyIpc()
  setLocalPtyProvider(original)
  setPtyHostBindings({})
  ptyOwnership.delete(id)
  ptyIncarnationById.delete(id)
  ptySizes.delete(id)
  activeRendererPtys.delete(id)
  visibleRendererPtys.delete(id)
  rendererVisibilityKnownPtys.delete(id)
  clearHiddenRendererPtyDeliveryState(id)
}
