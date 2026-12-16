import { randomUUID } from 'node:crypto'
import type { DesktopBrowserBridgeUnroutedReason } from '../../../shared/browser/client-hosting/desktop-browser-bridge-protocol'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { ORCAD_WSL_HOST_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-server-launch-env'

let hostEnabled = false

/** Only managed SSH hosts serve the desktop bridge; WSL and user-started hosts use paired page hosts. */
export function isManagedDesktopBrowserBridgeHostEnv(
  env: NodeJS.ProcessEnv = process.env
): boolean {
  return Boolean(env[ORCAD_MANAGED_ACTIVATION_ROOT_ENV]) && env[ORCAD_WSL_HOST_ENV] !== '1'
}

export function setDesktopBrowserBridgeHostEnabled(enabled: boolean): void {
  hostEnabled = enabled
}

export function isDesktopBrowserBridgeHostEnabled(): boolean {
  return hostEnabled
}

/** Tracks connected, permitted desktops that withheld browser control due to This-device routing. */
export class DesktopBrowserBridgeUnroutedState {
  private readonly reasons = new Map<string, DesktopBrowserBridgeUnroutedReason>()

  attach(reason: DesktopBrowserBridgeUnroutedReason): { attachmentId: string; detach(): void } {
    const attachmentId = randomUUID()
    this.reasons.set(attachmentId, reason)
    return { attachmentId, detach: () => void this.reasons.delete(attachmentId) }
  }

  latestReason(): DesktopBrowserBridgeUnroutedReason | null {
    let latest: DesktopBrowserBridgeUnroutedReason | null = null
    for (const reason of this.reasons.values()) {
      latest = reason
    }
    return latest
  }
}
