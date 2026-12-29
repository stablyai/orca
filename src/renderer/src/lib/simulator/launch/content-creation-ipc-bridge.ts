import { createLazyEventBridge } from '@/hooks/ipc-events/lazy-event-bridge'

type EmulatorApi = NonNullable<Window['api']['emulator']>
export type EmulatorEvent<K extends 'onAutoAttach' | 'onPaneFocus' | 'onSessionEnded'> = Parameters<
  Parameters<EmulatorApi[K]>[0]
>[0]

export function registerContentCreationIpcBridge(unsubs: (() => void)[]): void {
  const emulator = window.api.emulator
  if (!emulator) {
    return
  }
  // Simulator tab code loads on the first emulator event.
  const handlers = createLazyEventBridge(() => import('./content-creation-handlers'))
  unsubs.push(
    handlers.dispose,
    emulator.onAutoAttach(
      handlers.bind((module, payload: EmulatorEvent<'onAutoAttach'>) =>
        module.applyEmulatorAutoAttach(payload)
      )
    ),
    emulator.onPaneFocus(
      handlers.bind((module, payload: EmulatorEvent<'onPaneFocus'>) =>
        module.applyEmulatorPaneFocus(payload)
      )
    ),
    emulator.onSessionEnded(
      handlers.bind((module, detail: EmulatorEvent<'onSessionEnded'>) =>
        module.publishEmulatorSessionEnded(detail)
      )
    )
  )
}
