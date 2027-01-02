import { antigravityHookService } from '../antigravity/hooks/hook-service'
import { updateHookTransport } from '../agent-hooks/installation/agent-hook-host-settings'
import type { AgentHookServer } from '../agent-hooks/server/agent-hook-server'
import * as wslHookRelay from '../agent-hooks/wsl-relay/lazy-wsl-hook-relay'
import { setDefaultWslDistroOverride } from '../git/command-runner/host-routing/wsl-command-resolution'
import type { Store } from '../persistence/loading-store/store'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

export async function prepareDesktopWslHookSettings(
  store: Store,
  server: AgentHookServer
): Promise<(updates: Partial<GlobalSettings>, settings: GlobalSettings) => void> {
  if (process.versions.electron) {
    const { getRelocatedDaemonHost } =
      await import('../daemon/executable-host/windows/daemon-host-relocation')
    antigravityHookService.setWindowsRuntimePathProvider(
      async () => (await getRelocatedDaemonHost())?.execPath ?? process.execPath
    )
  }
  setDefaultWslDistroOverride(store.getSettings().terminalWindowsWslDistro ?? null)
  wslHookRelay.setWslHookRelaySettingsResolver(store.getSettings)
  return (updates, settings) => {
    if ('terminalWindowsWslDistro' in updates) {
      setDefaultWslDistroOverride(settings.terminalWindowsWslDistro ?? null)
    }
    updateHookTransport(server, wslHookRelay, updates, settings)
  }
}
