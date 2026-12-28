import React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { getWorktreeStatusLabel } from '@/lib/workspace/activity/worktree-status'
import { findIndexedWorktrees } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { DetailHeader } from '../metadata/WorktreeCardMetadataControls'
import WorktreeCardAgents from '../activity/WorktreeCardAgents'
import {
  WorktreeCardDetailSection,
  WorktreeCardDetailSectionContent
} from './WorktreeCardDetailSection'
import StatusIndicator from '../surface/StatusIndicator'
import { useWorktreeActivityStatus } from '../activity/use-worktree-activity-status'
import { useWorktreeAgentRows } from '../activity/useWorktreeAgentRows'
import { useStructuredClosedChats } from '@/runtime/native-chat/status/use-structured-closed-chats'
import {
  WORKTREE_CONTEXT_MENU_PORTAL_SCOPE_ATTR,
  WorktreeContextMenuPortalScope
} from '../../workspace-actions/context-menu/worktree-context-menu-policy'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import {
  applyAgentPaneActivityFlags,
  createAgentPaneActivityFlags,
  rankWorktreeStatus
} from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { worktreeCopyOwnerKey } from '@/store/slices/worktrees/metadata/worktree-copy-review-clear'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'

/** A one-line card's status and agent rows, which the line itself has no room for. */
export function WorktreeCardLineActivity({
  worktreeId,
  executionHostId,
  runtimeOwnerEnvironmentId,
  workspaceMenuEnabled
}: {
  worktreeId: string
  executionHostId: ExecutionHostId
  runtimeOwnerEnvironmentId?: string
  workspaceMenuEnabled: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const menuScope = React.useContext(WorktreeContextMenuPortalScope)
  const workspaceStatus = useWorktreeActivityStatus(worktreeId)
  const hasHostCopies = useAppStoreFields(['worktreesByRepo'], (state) => {
    const copies = findIndexedWorktrees(selectWorktreesByRepo(state), worktreeId)
    if (copies.length < 2) {
      return false
    }
    const firstOwner = worktreeCopyOwnerKey(copies[0])
    return copies.some((copy) => worktreeCopyOwnerKey(copy) !== firstOwner)
  })
  const runtimeOwner = runtimeOwnerEnvironmentId?.trim()
  const activityHostId =
    hasHostCopies && runtimeOwner ? toRuntimeExecutionHostId(runtimeOwner) : executionHostId
  const agents = useWorktreeAgentRows(worktreeId, true, activityHostId)
  const listed = useStructuredClosedChats(activityHostId, worktreeId)
  let status = workspaceStatus
  if (hasHostCopies) {
    // The bare-ID rollup cannot attribute terminal titles or permission to one copy.
    const flags = createAgentPaneActivityFlags()
    for (const { entry, state } of agents) {
      if (state === entry.state && !entry.restoredUnconfirmed) {
        applyAgentPaneActivityFlags(flags, entry)
      }
    }
    status = rankWorktreeStatus('active', flags)
  }
  // Closed and Done chats stay reachable here once no agent is open.
  const hasRows = agents.length > 0 || listed.length > 0
  if (!hasRows && status !== 'permission') {
    return null
  }
  const statusLabel =
    status === 'permission'
      ? t('auto.components.skills.skillPlanOpCopy.needsAttention', 'Needs attention')
      : getWorktreeStatusLabel(status)
  const subject = t('auto.components.sidebar.WorktreeCardAgents.1b0a156717', 'Agents')
  const label =
    agents.length > 0 || status === 'permission'
      ? t('sidebar.agentSummary.mixedStates', '{{subject}}: {{states}}', {
          subject,
          states: statusLabel
        })
      : subject
  return (
    <WorktreeCardDetailSection data-worktree-card-line-activity="" className="relative">
      <DetailHeader
        icon={
          <StatusIndicator
            status={status}
            showTooltip={false}
            className="[--agent-working-text:currentColor] [&_svg]:text-inherit [&>.rounded-full]:bg-current"
          />
        }
        label={label}
        count={agents.length}
      />
      {hasRows && (
        <WorktreeCardDetailSectionContent
          {...{
            [WORKTREE_CONTEXT_MENU_PORTAL_SCOPE_ATTR]: workspaceMenuEnabled ? menuScope : undefined
          }}
        >
          <WorktreeCardAgents
            worktreeId={worktreeId}
            executionHostId={activityHostId}
            className="mt-0"
          />
        </WorktreeCardDetailSectionContent>
      )}
    </WorktreeCardDetailSection>
  )
}
