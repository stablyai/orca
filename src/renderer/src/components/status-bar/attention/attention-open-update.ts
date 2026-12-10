import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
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
    state.setUpdateCardCollapsed(false)
  } else if (id === 'servers') {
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
