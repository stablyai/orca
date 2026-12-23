import React from 'react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { AgentStateDot, agentStateLabel } from '@/components/agent/status/AgentStateDot'
import { useAgentRowConversationName } from '@/components/dashboard/rows/use-agent-row-conversation-name'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { viewClaudeAgentFromRow } from '@/lib/agent-session/navigation/claude-agent-row-view'
import { cn } from '@/lib/class-names'
import { useNow } from '@/lib/window-activity/use-now'
import { findIndexedWorktrees } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { worktreeCopyOwnerKey } from '@/store/slices/worktrees/metadata/worktree-copy-review-clear'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { useAgentRowMenuTrigger } from '../../workspace-actions/context-menu/agent-row-menu-target'
import {
  WORKTREE_CONTEXT_MENU_PORTAL_SCOPE_ATTR,
  WorktreeContextMenuPortalScope
} from '../../workspace-actions/context-menu/worktree-context-menu-policy'
import { useWorktreeActivityStatus } from '../activity/use-worktree-activity-status'
import { useWorktreeAgentActivation } from '../activity/use-worktree-agent-activation'
import { useWorktreeAgentRows } from '../activity/useWorktreeAgentRows'
import { HOVER_CARD_LINE, HoverCardGlyph } from './hover-card-line'
import { getHoverAgentLines, isSameName, type HoverAgentLine } from './hover-agent-lines'

/** One line per agent that works, failed or needs you. Mounted only while the card is open. */
export function HoverCardAgentLines({
  workspace,
  cardTitle,
  closeHover
}: {
  workspace: Worktree
  cardTitle: string
  closeHover: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const now = useNow(30_000)
  const menuScope = React.useContext(WorktreeContextMenuPortalScope)
  const workspaceStatus = useWorktreeActivityStatus(workspace.id)
  const hasHostCopies = useAppStoreFields(['worktreesByRepo'], (state) => {
    const copies = findIndexedWorktrees(selectWorktreesByRepo(state), workspace.id)
    return copies.some((copy) => worktreeCopyOwnerKey(copy) !== worktreeCopyOwnerKey(copies[0]))
  })
  const runtimeOwner = workspace.runtimeOwnerEnvironmentId?.trim()
  const hostId =
    hasHostCopies && runtimeOwner
      ? toRuntimeExecutionHostId(runtimeOwner)
      : (workspace.hostId ?? 'local')
  const activate = useWorktreeAgentActivation(workspace.id, hostId)
  const lines = getHoverAgentLines(
    useWorktreeAgentRows(workspace.id, true, hostId),
    cardTitle,
    now,
    t
  )
  // Why: a terminal can ask before any agent is known; that status is per id, so not with copies.
  const needsYouWithoutAgent =
    workspaceStatus === 'permission' &&
    !hasHostCopies &&
    !lines.some((line) => line.kind === 'needs-you')
  if (lines.length === 0 && !needsYouWithoutAgent) {
    return null
  }
  return (
    <div {...{ [WORKTREE_CONTEXT_MENU_PORTAL_SCOPE_ATTR]: menuScope ?? undefined }}>
      {needsYouWithoutAgent ? (
        <div className="flex gap-2 py-1">
          <HoverCardGlyph>
            <AgentStateDot state="permission" size="md" title={null} />
          </HoverCardGlyph>
          <span>{t('sidebar.cardSlot.needsYou', 'Needs you')}</span>
        </div>
      ) : null}
      {lines.map((line) => (
        <HoverCardAgentLine
          key={line.row.paneKey}
          line={line}
          cardTitle={cardTitle}
          now={now}
          onOpen={() => {
            closeHover()
            activate(line.row.tab.id, line.row.activationPaneKey ?? line.row.paneKey)
            void viewClaudeAgentFromRow(line.row)
          }}
        />
      ))}
    </div>
  )
}

function HoverCardAgentLine({
  line: { row, state, progress, kind, text, at },
  cardTitle,
  now,
  onOpen
}: {
  line: HoverAgentLine
  cardTitle: string
  now: number
  onOpen: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const chatName = useAgentRowConversationName(row)
  const menuTrigger = useAgentRowMenuTrigger(row, onOpen, undefined)
  const word =
    kind === 'needs-you'
      ? t('sidebar.cardSlot.needsYou', 'Needs you')
      : kind === 'failed'
        ? t('sidebar.cardSlot.failed', 'Failed')
        : t('sidebar.cardSlot.working', 'Working')
  const shown = text ?? (chatName && !isSameName(chatName, cardTitle) ? chatName : word)
  const time = at === null ? null : formatUiShortTimeAgo(at, locale, now)
  return (
    <button
      type="button"
      data-workspace-agent-row=""
      aria-label={[formatAgentTypeLabel(row.agentType), agentStateLabel(state, t), shown, time]
        .filter(Boolean)
        .join(', ')}
      className={cn(
        HOVER_CARD_LINE,
        'w-[calc(100%+0.75rem)] outline-none focus-visible:ring-2 focus-visible:ring-ring'
      )}
      onClick={onOpen}
      {...menuTrigger}
    >
      <HoverCardGlyph>
        <AgentStateDot state={state} size="md" title={null} progress={progress} />
      </HoverCardGlyph>
      <span
        className={cn(
          'min-w-0 flex-1',
          kind === 'needs-you'
            ? 'line-clamp-3 break-words'
            : cn(
                'text-muted-foreground',
                kind === 'failed' ? 'line-clamp-2 break-words' : 'truncate'
              )
        )}
      >
        {shown}
      </span>
      <span className="flex h-4 shrink-0 items-center gap-1.5 text-muted-foreground tabular-nums">
        <AgentTypeIcon agentType={row.agentType} size={13} />
        {time}
      </span>
    </button>
  )
}
