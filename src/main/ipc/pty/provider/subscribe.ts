import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import {
  localBackgroundStreamUnsub,
  localDataUnsub,
  localExitUnsub,
  localWriteUnavailableUnsub,
  setLocalBackgroundStreamUnsub,
  setLocalDataUnsub,
  setLocalExitUnsub,
  setLocalWriteUnavailableUnsub
} from './listener-lifecycle'
import { localProvider } from './registry'

export type PtyProviderListeners = {
  data: Parameters<IPtyProvider['onData']>[0]
  exit: Parameters<IPtyProvider['onExit']>[0]
  background: Parameters<NonNullable<IPtyProvider['onBackgroundStreamEvent']>>[0]
  unavailable: Parameters<NonNullable<IPtyProvider['onWriteUnavailable']>>[0]
}

export function subscribeToPtyProvider(listeners: PtyProviderListeners): void {
  localDataUnsub?.()
  localExitUnsub?.()
  localBackgroundStreamUnsub?.()
  localWriteUnavailableUnsub?.()

  setLocalWriteUnavailableUnsub(localProvider.onWriteUnavailable?.(listeners.unavailable) ?? null)
  setLocalBackgroundStreamUnsub(
    localProvider.onBackgroundStreamEvent?.(listeners.background) ?? null
  )
  setLocalDataUnsub(localProvider.onData(listeners.data))
  setLocalExitUnsub(localProvider.onExit(listeners.exit))
}
