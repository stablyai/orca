import { randomUUID } from 'node:crypto'
import type { DaemonProcessHandle } from '../../launch/daemon-spawner'
import { getCurrentDaemonAdapter, type DaemonProvider } from './daemon-provider-routing'

let preview: { token: string; daemonNonce?: string } | undefined

export function deferredDaemonPreviewToken(): string {
  preview ??= { token: randomUUID() }
  return preview.token
}

export function resolveDaemonPreviewNonce(token: string): string {
  return preview?.token === token ? (preview.daemonNonce ?? token) : token
}

export function expireDeferredDaemonPreview(): void {
  preview = undefined
}

// Disk policy only describes a daemon launched by this attempt.
export function bindDeferredDaemonPreview(
  provider: DaemonProvider,
  handle: DaemonProcessHandle | null
): void {
  if (!preview) {
    return
  }
  if (
    preview.daemonNonce ||
    handle?.adopted ||
    handle?.inheritedSessions ||
    handle?.mode ||
    !handle?.launchNonce ||
    getCurrentDaemonAdapter(provider).getDaemonIdentity()?.launchNonce !== handle.launchNonce
  ) {
    expireDeferredDaemonPreview()
    return
  }
  preview.daemonNonce = handle.launchNonce
}
