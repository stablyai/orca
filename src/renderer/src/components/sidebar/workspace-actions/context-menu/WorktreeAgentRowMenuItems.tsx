import { ListX, X } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useWorktreeAgentRows } from '../../workspace-card/activity/useWorktreeAgentRows'
import {
  finishedAgentRowPaneKeys,
  isDismissibleFinishedAgentRow
} from '../../workspace-card/activity/worktree-agent-row-dismissal'
import { tabHasLivePty } from '../../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'

/** Mounted only inside open menu content, so the row subscription never runs per closed card. */
export function WorktreeAgentRowMenuItems({
  worktreeId,
  executionHostId,
  agentRowPaneKey,
  disabled
}: {
  worktreeId: string
  executionHostId: ExecutionHostId
  agentRowPaneKey: string | null
  disabled: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const rows = useWorktreeAgentRows(worktreeId, true, executionHostId)
  const ptyIdsByTabId = useAppStore((s) => s.ptyIdsByTabId)
  const finished = finishedAgentRowPaneKeys(rows, ptyIdsByTabId)
  const clickedRow =
    agentRowPaneKey === null ? undefined : rows.find((row) => row.paneKey === agentRowPaneKey)
  const canDismissClicked =
    clickedRow !== undefined &&
    isDismissibleFinishedAgentRow(clickedRow, tabHasLivePty(ptyIdsByTabId, clickedRow.tab.id))
  if (!canDismissClicked && finished.length === 0) {
    return null
  }
  return (
    <>
      {canDismissClicked && (
        <DropdownMenuItem
          onSelect={() => appStoreActions.dropAgentStatus(clickedRow.paneKey)}
          disabled={disabled}
        >
          <X className="size-3.5" />
          {t('auto.components.sidebar.WorktreeContextMenu.dismissAgent', 'Dismiss Agent')}
        </DropdownMenuItem>
      )}
      {finished.length > 0 && (
        <DropdownMenuItem
          onSelect={() => {
            for (const paneKey of finished) {
              appStoreActions.dropAgentStatus(paneKey)
            }
          }}
          disabled={disabled}
        >
          <ListX className="size-3.5" />
          {t(
            'auto.components.sidebar.WorktreeContextMenu.clearFinishedAgents',
            'Clear Finished Agents ({{count}})',
            { count: finished.length }
          )}
        </DropdownMenuItem>
      )}
    </>
  )
}
