import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isWebClient } from '../components/sidebar/workspace-card/controller/worktree-card-model'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '../../../shared/remote-runtime/remote-runtime-client-error-classification'
import type { RuntimeHostStatusSnapshot } from '../../../shared/remote-runtime/host-status/runtime-host-status'
import { relaunchFromStartupNotice } from './startup-relaunch'

function hasReadyTransport(snapshots: readonly RuntimeHostStatusSnapshot[]): boolean {
  return snapshots.some((snapshot) => snapshot.transport === 'ready' && !snapshot.retired)
}

/** Web host supplies catalog, so down transport can fail otherwise untouched hydration. Ready-socket failures remain real hydration faults. */
export async function isWebHostUnreachableAtStartup(error: unknown): Promise<boolean> {
  if (
    !isWebClient() ||
    !isRecoverableRemoteRuntimeConnectionError(toRemoteRuntimeClientErrorLike(error))
  ) {
    return false
  }
  try {
    const snapshots = (await window.api.runtimeEnvironments?.getStatusSnapshots?.()) ?? []
    return !hasReadyTransport(snapshots)
  } catch {
    return true
  }
}

/** Report unreachable host and reload cleanly when its independently reconnecting transport becomes ready. */
export function announceWebHostUnreachableAtStartup(signal: AbortSignal): void {
  toast.error(translate('auto.startup.webHostUnreachable.title', "Couldn't reach your Orca host"), {
    description: translate(
      'auto.startup.webHostUnreachable.description',
      "Nothing was lost. Orca will reload when the host answers, and won't save changes until then."
    ),
    duration: Infinity,
    dismissible: true,
    action: {
      label: translate('auto.startup.webHostUnreachable.retry', 'Retry now'),
      onClick: relaunchFromStartupNotice
    }
  })
  let reloading = false
  let unsubscribe: (() => void) | undefined
  const reloadOnce = (snapshots: readonly RuntimeHostStatusSnapshot[]): void => {
    if (!reloading && hasReadyTransport(snapshots)) {
      reloading = true
      unsubscribe?.()
      relaunchFromStartupNotice()
    }
  }
  const statusApi = window.api.runtimeEnvironments
  unsubscribe = statusApi?.onStatusChanged?.((snapshot) => reloadOnce([snapshot]))
  // A torn-down startup pass (StrictMode, window reuse) must not reload the renderer later.
  signal.addEventListener(
    'abort',
    () => {
      reloading = true
      unsubscribe?.()
    },
    { once: true }
  )
  // A reconnect that landed between the unreachable check and subscribing publishes nothing new.
  void statusApi
    ?.getStatusSnapshots?.()
    .then(reloadOnce)
    .catch(() => {})
}
