import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { routeAppViewToMainWindow } from '@/lib/workspace/ownership/route-app-view-to-main-window'
import { wslHostsAvailable } from '@/runtime/hosts/wsl/use-wsl-hosts-enabled'
import { requestSkillFreshnessUpdateDialog } from '../../skills/freshness/skill-freshness-update-dialog'
import type { AttentionUpdateId } from './attention-update-notices'
import { pendingWslRuntimeUpdateHostIds } from './wsl-runtime-update-hosts'

type OpenUpdateState = Pick<
  AppState,
  | 'setUpdateCardCollapsed'
  | 'setRemoteServerUpdateDialogOpen'
  | 'openSettingsPage'
  | 'openSettingsTarget'
  | 'runtimeEnvironments'
  | 'wslHostStatuses'
  | 'wslHostServerFiles'
>

/** Opens where an update row's own actions live, as its old status item did. */
export function openAttentionUpdate(
  id: AttentionUpdateId,
  state: OpenUpdateState = useAppStore.getState(),
  available: boolean = wslHostsAvailable()
): void {
  if (id === 'app') {
    if (!isMainWindow()) {
      routeAppViewToMainWindow({ view: 'app-update' })
      return
    }
    state.setUpdateCardCollapsed(false)
  } else if (id === 'servers' || id === 'outdated-servers') {
    state.setRemoteServerUpdateDialogOpen(true)
  } else if (id === 'wsl-runtime') {
    // One host opens its own row, with Update; several open the WSL hosts list.
    const hostIds = pendingWslRuntimeUpdateHostIds(state, available)
    state.openSettingsPage()
    state.openSettingsTarget({
      pane: 'servers',
      repoId: null,
      sectionId: hostIds.length === 1 ? hostIds[0] : 'wsl-hosts'
    })
  } else {
    requestSkillFreshnessUpdateDialog()
  }
}
