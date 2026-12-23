import { createLazyEventBridge } from '@/hooks/ipc-events/lazy-event-bridge'

type EmulatorApi = NonNullable<Window['api']['emulator']>
export type EmulatorEvent<K extends 'onAutoAttach' | 'onPaneFocus' | 'onSessionEnded'> = Parameters<
  Parameters<EmulatorApi[K]>[0]
>[0]

export function registerContentCreationIpcBridge(
  unsubs: (() => void)[],
  isRuntimeEnvironmentActive: () => boolean
): void {
  const emulator = window.api.emulator
  if (!emulator) {
    return
  }
  // Simulator tab code loads on the first emulator event; the runtime gate reads arrival-time state.
  const handlers = createLazyEventBridge(() => import('./content-creation-handlers'))
  const unlessRuntime =
    <T>(deliver: (payload: T) => void) =>
    (payload: T): void => {
      if (!isRuntimeEnvironmentActive()) {
        deliver(payload)
      }
    }
  unsubs.push(
    handlers.dispose,
    emulator.onAutoAttach(
      unlessRuntime(
        handlers.bind((module, payload: EmulatorEvent<'onAutoAttach'>) =>
          module.applyEmulatorAutoAttach(payload)
        )
      )
    ),
    emulator.onPaneFocus(
      unlessRuntime(
        handlers.bind((module, payload: EmulatorEvent<'onPaneFocus'>) =>
          module.applyEmulatorPaneFocus(payload)
        )
      )
    ),
    emulator.onSessionEnded(
      unlessRuntime(
        handlers.bind((module, detail: EmulatorEvent<'onSessionEnded'>) =>
          module.publishEmulatorSessionEnded(detail)
        )
      )
    )
  )
}
