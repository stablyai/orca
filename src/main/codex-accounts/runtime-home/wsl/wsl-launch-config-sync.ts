import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import { parseWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { syncWslCodexConfigInDistro } from '../../../codex/configuration/settings/wsl-codex-config-sync'
import { getDefaultWslDistro } from '../../../wsl/discovery/distro-catalog'
import { getWslSystemCodexHomePath } from './wsl-codex-home-paths'

/** Syncs settings and instructions inside the distro (one helper run) before Codex spawns. */
export async function syncWslConfigAndGlobalInstructionsForLaunch(
  target: CodexAccountSelectionTarget,
  runtimeHomePath: string | null,
  /** False: must not start the distro. */
  forLaunch = true
): Promise<void> {
  const runtimeHome = runtimeHomePath ? parseWslUncPath(runtimeHomePath) : null
  if (!runtimeHomePath || !runtimeHome) {
    return
  }
  const distro = runtimeHome.distro || target.wslDistro?.trim() || getDefaultWslDistro()
  if (!distro) {
    return
  }
  const systemHomePath = getWslSystemCodexHomePath({ runtime: 'wsl', wslDistro: distro })
  const systemHome = systemHomePath ? parseWslUncPath(systemHomePath) : null
  if (!systemHome || systemHome.linuxPath === runtimeHome.linuxPath) {
    return
  }
  await syncWslCodexConfigInDistro({
    distro,
    linuxSystemHome: systemHome.linuxPath,
    homes: [{ runtimeHomePath, linuxRuntimeHome: runtimeHome.linuxPath }],
    forLaunch
  })
}
