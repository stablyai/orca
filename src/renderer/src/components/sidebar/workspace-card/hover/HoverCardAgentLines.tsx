import type React from 'react'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { agentStateLabel } from '@/lib/agent-status/presentation/agent-state-label'
import { useAgentRowConversationName } from '@/components/dashboard/rows/use-agent-row-conversation-name'
import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { viewClaudeAgentFromRow } from '@/lib/agent-session/navigation/claude-agent-row-view'
import { cn } from '@/lib/class-names'
import { useNow } from '@/lib/window-activity/use-now'
import { resolveIndexedWorktreeOwner } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { formatAgentTypeLabel } from '../../../../../../shared/agent-status/presentation/agent-type-label'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { useAgentRowMenuTrigger } from '../../workspace-actions/context-menu/agent-row-menu-target'
import WorktreeCardAgents from '../activity/WorktreeCardAgents'
import { useWorktreeActivityStatus } from '../activity/use-worktree-activity-status'
import { useWorktreeAgentActivation } from '@/lib/agent-session/open/use-worktree-agent-activation'
import { useIsWorktreePickingSendTarget } from '../activity/use-worktree-agent-send-targets'
import { useWorktreeAgentRows } from '../activity/useWorktreeAgentRows'
import { HOVER_CARD_LINE, HoverCardGlyph } from './hover-card-line'
import { getHoverAgentLines, isSameName, type HoverAgentLine } from './hover-agent-lines'
import { useChatRequest } from './use-chat-request'

type AgentLinesProps = {
  workspace: Worktree
  cardTitle: string
  closeHover: () => void
}

/** The workspace's agents; while a note picks a recipient, the rows that can be picked. */
export function HoverCardAgentLines(props: AgentLinesProps): React.JSX.Element {
  const { workspace } = props
  const onSeveralHosts = useAppStoreFields(
    ['worktreesByRepo'],
    (state) =>
      resolveIndexedWorktreeOwner(selectWorktreesByRepo(state), workspace.id).kind === 'ambiguous'
  )
  const server = workspace.runtimeOwnerEnvironmentId?.trim()
  // Like the sidebar rows, a workspace that names no host stays unqualified, unless it has a copy.
  const hostId = server
    ? toRuntimeExecutionHostId(server)
    : (workspace.hostId ?? (onSeveralHosts ? LOCAL_EXECUTION_HOST_ID : undefined))
  return useIsWorktreePickingSendTarget(workspace.id) ? (
    <WorktreeCardAgents worktreeId={workspace.id} executionHostId={hostId} />
  ) : (
    <AgentLines {...props} hostId={hostId} />
  )
}

/** One line per agent that works, failed or needs you. */
function AgentLines({
  workspace,
  hostId,
  cardTitle,
  closeHover
}: AgentLinesProps & { hostId?: ExecutionHostId }): React.JSX.Element {
  const t = useTranslate()
  const now = useNow(30_000)
  const status = useWorktreeActivityStatus(workspace.id, hostId)
  const activate = useWorktreeAgentActivation(workspace.id, hostId)
  const lines = getHoverAgentLines(
    useWorktreeAgentRows(workspace.id, true, hostId),
    cardTitle,
    now,
    t
  )
  // Why: a terminal can ask before any agent is known.
  const needsYouWithoutAgent =
    status === 'permission' && !lines.some((line) => line.kind === 'needs-you')
  return (
    <>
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
    </>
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
  const request = useChatRequest(row)
  const menuTrigger = useAgentRowMenuTrigger(row, onOpen, undefined, () =>
    appStoreActions.dropAgentStatus(row.paneKey)
  )
  const word =
    kind === 'needs-you'
      ? t('sidebar.cardSlot.needsYou', 'Needs you')
      : kind === 'failed'
        ? t('sidebar.cardSlot.failed', 'Failed')
        : t('sidebar.cardSlot.working', 'Working')
  const own = (kind === 'needs-you' && request) || text
  const shown = own ?? (chatName && !isSameName(chatName, cardTitle) ? chatName : word)
  const time = at === null ? null : formatUiShortTimeAgo(at, locale, now)
  return (
    <button
      type="button"
      data-workspace-agent-row=""
      aria-label={[
        formatAgentTypeLabel(row.agentType),
        agentStateLabel(state, t),
        shown !== word && shown,
        time
      ]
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
        title={shown}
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
