import { randomUUID } from 'node:crypto'
import { getDaemonLifecycleEpoch } from './daemon-provider-lazy-init'
import { getCurrentDaemonAdapter, type DaemonProvider } from './daemon-provider-routing'

let limitPreview: { epoch: number; token: string; daemonNonce?: string | null } | undefined

export function deferredTerminalLimitToken(): string {
  const epoch = getDaemonLifecycleEpoch()
  if (limitPreview?.epoch !== epoch) {
    limitPreview = { epoch, token: randomUUID() }
  }
  return limitPreview.token
}

export function resolveTerminalLimitNonce(token: string): string {
  return limitPreview?.token === token && limitPreview.epoch === getDaemonLifecycleEpoch()
    ? (limitPreview.daemonNonce ?? token)
    : token
}

// Bind a passive preview once, before a restart or reconnect can replace the first daemon.
export function bindDeferredTerminalLimit(provider: DaemonProvider): void {
  if (limitPreview?.epoch === getDaemonLifecycleEpoch() && limitPreview.daemonNonce === undefined) {
    limitPreview.daemonNonce =
      getCurrentDaemonAdapter(provider).getDaemonIdentity()?.launchNonce ?? null
  }
}
