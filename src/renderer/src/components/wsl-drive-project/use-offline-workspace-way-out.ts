import { useWslBridgeDistroRegistryWatch } from '@/components/wsl-move/wsl-bridge-distro-registry'
import { useWslBridgeOfflineStep } from '@/components/wsl-move/distro-offline/use-wsl-bridge-offline-step'
import { useTranslate } from '@/i18n/use-translate'
import { getLocalRepoProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { useWslHostsMovesPaused } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import type { Repo } from '#shared/repository/repo-types'
import { openProjectRuntimeSettings } from './wsl-worktrees-in-distro'

/**
 * What an offline workspace inside WSL says, and the settings that move it to the project's drive;
 * null where they don't offer the move (paused, the project doesn't run in WSL, or the distro is gone).
 */
export function useOfflineWorkspaceWayOut(
  repo: Pick<Repo, 'id'>,
  distro: string
): {
  why: string
  openMove: (() => void) | null
} {
  const t = useTranslate()
  const isPaused = useWslHostsMovesPaused()
  const runsInWsl = useAppStoreFields(
    ['projects', 'repos', 'settings'],
    // Only Windows has offline workspaces.
    (state) => {
      const runtime = getLocalRepoProjectExecutionRuntimeContext(state, repo.id, 'win32')
      return runtime?.status === 'resolved' && runtime.runtime.kind === 'wsl'
    }
  )
  useWslBridgeDistroRegistryWatch()
  const { step, why } = useWslBridgeOfflineStep({ distro, drive: null, why: () => '' })
  if (step === 'notInstalled') {
    return { why, openMove: null }
  }
  if (isPaused || !runsInWsl) {
    return {
      why: t(
        'wslMove.offline.workspaceWhy',
        'Orca no longer opens folders inside WSL from Windows. Remove it from Orca (its files stay in WSL), or open it from a WSL terminal.'
      ),
      openMove: null
    }
  }
  return {
    why: t(
      'wslMove.offline.workspaceMoveInSettings',
      'Orca no longer opens folders inside WSL from Windows. To keep using this workspace, move it to your Windows drive in the project’s settings, under “Project runtime”. You can also open the folder in a WSL terminal, or remove it from Orca (its files stay in WSL).'
    ),
    openMove: () => openProjectRuntimeSettings(repo.id)
  }
}
