import { randomUUID } from 'node:crypto'
import { getDaemonLifecycleEpoch } from './daemon-provider-lazy-init'
import { getCurrentDaemonAdapter, type DaemonProvider } from './daemon-provider-routing'

let preview: { epoch: number; token: string; daemonNonce?: string | null } | undefined

export function deferredDaemonPreviewToken(): string {
  const epoch = getDaemonLifecycleEpoch()
  if (preview?.epoch !== epoch) {
    preview = { epoch, token: randomUUID() }
  }
  return preview.token
}

export function resolveDaemonPreviewNonce(token: string): string {
  return preview?.token === token && preview.epoch === getDaemonLifecycleEpoch()
    ? (preview.daemonNonce ?? token)
    : token
}

// Bind a passive preview once, before a restart or reconnect can replace the first daemon.
export function bindDeferredDaemonPreview(provider: DaemonProvider): void {
  if (preview?.epoch === getDaemonLifecycleEpoch() && preview.daemonNonce === undefined) {
    preview.daemonNonce = getCurrentDaemonAdapter(provider).getDaemonIdentity()?.launchNonce ?? null
  }
}
