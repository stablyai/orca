import {
  agentHookHostSettings,
  type ptyHookSettings
} from '../installation/agent-hook-host-settings'
import { withTimeout } from '#shared/concurrency/promise-timeout-fallback'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { WslHookRelayManager } from './wsl-hook-relay-manager'
import type { awaitExplicitAgentPluginGuestReadiness } from './wsl-agent-plugin-readiness'

type SettingsResolver = () => GlobalSettings | null

let loadedManager: WslHookRelayManager | null = null
let pendingManager: Promise<WslHookRelayManager> | null = null
let settingsResolver: SettingsResolver | null = null
let permanentlyDisposed = false

export function setWslHookRelaySettingsResolver(resolver: SettingsResolver): void {
  settingsResolver = () => agentHookHostSettings(resolver(), true)
  loadedManager?.setManagedHookSettingsResolver(settingsResolver)
}

export function getLoadedWslHookRelayManager(): WslHookRelayManager | null {
  return loadedManager
}

export function resumeLoadedWslHookRelays(): void {
  loadedManager?.resumeStoppedRelays()
}

export function disposeLoadedWslHookRelays(options?: { permanent?: boolean }): void {
  if (options?.permanent !== false) {
    permanentlyDisposed = true
  }
  loadedManager?.disposeAll(options)
}

export function loadWslHookRelayManager(): Promise<WslHookRelayManager> {
  if (loadedManager) {
    return Promise.resolve(loadedManager)
  }
  if (!pendingManager) {
    const pending = import('./wsl-hook-relay-manager')
      .then(({ wslHookRelayManager }) => {
        if (settingsResolver) {
          wslHookRelayManager.setManagedHookSettingsResolver(settingsResolver)
        }
        if (permanentlyDisposed) {
          wslHookRelayManager.disposeAll()
        }
        loadedManager = wslHookRelayManager
        return wslHookRelayManager
      })
      .catch((error: unknown) => {
        if (pendingManager === pending) {
          pendingManager = null
        }
        throw error
      })
    pendingManager = pending
  }
  return pendingManager
}

export async function loadWslPtyHookRelay(
  distro: string | null,
  hooks: ReturnType<typeof ptyHookSettings>
) {
  const manager = await loadWslHookRelayManager()
  if (
    (hooks.reuseHook('omp') || hooks.reuseHook('opencode') || hooks.reuseHook('opencode2')) &&
    !manager.getGuestEndpointFilePath(distro)
  ) {
    // Give a warm guest a chance to report existing paths. No agent means transport only.
    await withTimeout(manager.ensureForDistro(distro), 300, undefined)
  }
  return manager
}

export async function awaitWslAgentPluginGuestReadiness(
  args: Parameters<typeof awaitExplicitAgentPluginGuestReadiness>[0]
): Promise<void> {
  if (!args.isWsl) {
    return
  }
  // Load through the owner so the singleton carries the real settings resolver and
  // dispose/resume can see it; the bare singleton would treat null settings as hooks-on.
  const [readiness, manager] = await Promise.all([
    import('./wsl-agent-plugin-readiness'),
    loadWslHookRelayManager()
  ])
  await readiness.awaitExplicitAgentPluginGuestReadiness({ manager, ...args })
}
