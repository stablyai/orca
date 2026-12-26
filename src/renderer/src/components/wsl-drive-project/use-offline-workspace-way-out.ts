import { useTranslate } from '@/i18n/use-translate'
import { getLocalRepoProjectExecutionRuntimeContext } from '@/runtime/hosts/preflight/local-preflight-context'
import { useWslHostsAcceptNewWork } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { wslGitDistroOfRuntime } from '../../../../shared/execution-host/project-execution-runtime'
import type { Repo } from '../../../../shared/repository/repo-types'

/**
 * What an offline workspace inside WSL says, and the settings that move it to the project's drive;
 * null where the project's "Use Git for Windows" isn't offered (moves paused, or not on WSL Git).
 */
export function useOfflineWorkspaceWayOut(repo: Pick<Repo, 'id'>): {
  why: string
  openMove: (() => void) | null
} {
  const t = useTranslate()
  const acceptsNewWork = useWslHostsAcceptNewWork()
  const runsWslGit = useAppStoreFields(
    ['projects', 'repos', 'settings'],
    // Only Windows has offline workspaces.
    (state) =>
      !!wslGitDistroOfRuntime(getLocalRepoProjectExecutionRuntimeContext(state, repo.id, 'win32'))
  )
  if (!acceptsNewWork || !runsWslGit) {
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
      'wslMove.offline.workspaceMoveWhy',
      'Orca no longer opens folders inside WSL from Windows. To keep using this workspace, move it to your Windows drive: in the project’s settings under “Project runtime”, choose “Use Git for Windows”. You can also open the folder in a WSL terminal, or remove it from Orca (its files stay in WSL).'
    ),
    openMove: () => {
      appStoreActions.openSettingsTarget({
        pane: 'repo',
        repoId: repo.id,
        hostId: LOCAL_EXECUTION_HOST_ID
      })
      appStoreActions.openSettingsPage()
    }
  }
}
