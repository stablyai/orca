import { getAppEnvironment, hasAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { BunAotStagedHelper } from '#shared/runtime/bun-aot-rollout-policy'
import { APPIMAGE_DAEMON_HELPER, DAEMON_JIT_HELPERS } from '#shared/runtime/desktop-bun-aot-runtime'

let isDebOrRpm = false

export function setInstalledLinuxPackageType(packageType: string): void {
  isDebOrRpm = packageType === 'deb' || packageType === 'rpm'
}

/** The terminal daemon's switch for this install. An unknown package counts as an AppImage, the stricter one. */
export function installedDaemonHelper(): BunAotStagedHelper | undefined {
  return process.platform === 'linux' &&
    !isDebOrRpm &&
    hasAppEnvironment() &&
    getAppEnvironment().isPackaged?.()
    ? APPIMAGE_DAEMON_HELPER
    : DAEMON_JIT_HELPERS[process.platform]
}
