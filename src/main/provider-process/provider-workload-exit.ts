import { AsyncLocalStorage } from 'node:async_hooks'

export type ObserveProviderWorkloadExit = (proven: () => boolean) => void

// A direct chat may dispose a provider or a shared server lease. Its close owner supplies the proof.
export const providerCloseWorkloadScope = new AsyncLocalStorage<ObserveProviderWorkloadExit>()

export const nativeProviderWorkloadExited = new WeakSet<object>()
