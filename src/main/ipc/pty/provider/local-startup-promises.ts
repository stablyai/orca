import {
  ensureDaemonPtyProviderInitialized,
  getInFlightDaemonProviderInit,
  isDeferredDaemonInitPending
} from '../../../daemon/providers/lifecycle/daemon-provider-state'
import { settledDaemonRestart } from '../../../daemon/providers/lifecycle/daemon-restart-state'

import type { ResolvedPtyHost } from './registry'

import type { PtyIpcSessionOptions } from '../session'

import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'

export function createLocalPtyStartupPromises(options?: PtyIpcSessionOptions) {
  let cachedInFlightPair: {
    startup: Promise<void> | undefined
    inFlight: Promise<void>
    combined: Promise<void>
  } | null = null

  // Only local PTYs change ownership during this machine's daemon swap.
  const getLocalPtyStartupPromise = (
    hostId: ResolvedPtyHost = LOCAL_EXECUTION_HOST_ID
  ): Promise<void> | undefined => {
    if (hostId !== LOCAL_EXECUTION_HOST_ID) {
      return undefined
    }
    // Cold-start local spawns must await daemon handoff; other hosts own their startup.
    const startup = options?.awaitLocalPtyStartup?.()
    // Restart replacements must reach the new daemon.
    const restart = settledDaemonRestart()
    if (!startup && !restart && !isDeferredDaemonInitPending()) {
      return undefined
    }
    return (async () => {
      if (startup) {
        await startup
      }
      if (isDeferredDaemonInitPending()) {
        await ensureDaemonPtyProviderInitialized()
      }
      const activeRestart = settledDaemonRestart() ?? restart
      if (activeRestart) {
        await activeRestart
      }
    })()
  }

  const getLocalPtyProviderStartupPromise = (
    hostId: ResolvedPtyHost = LOCAL_EXECUTION_HOST_ID
  ): Promise<void> | undefined => {
    if (hostId !== LOCAL_EXECUTION_HOST_ID) {
      return undefined
    }
    const startup = options?.awaitLocalPtyProviderStartup?.() ?? options?.awaitLocalPtyStartup?.()
    const inFlight = getInFlightDaemonProviderInit()
    if (!inFlight) {
      // Preserve the exact startup promise identity for WeakMap-keyed exit-proof budgets.
      return startup
    }
    if (!startup) {
      return inFlight
    }
    if (cachedInFlightPair?.startup === startup && cachedInFlightPair.inFlight === inFlight) {
      return cachedInFlightPair.combined
    }
    const combined = Promise.all([startup, inFlight]).then(() => undefined)
    cachedInFlightPair = { startup, inFlight, combined }
    return combined
  }

  return { getLocalPtyStartupPromise, getLocalPtyProviderStartupPromise }
}
