import React, { useCallback, useMemo } from 'react'
import { LocateFixed } from 'lucide-react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import type { AgentListStatus } from '#shared/agent-status/presentation/agent-list-status'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { recomputeOn } from '@/lib/recompute-on'
import { useHostAgentCatalogRevision } from '@/runtime/native-chat/agent-catalogs/use-host-structured-agent'
import { jumpToWorktreeFromSidebar } from '@/components/activity/threads/worktree-jump-navigation'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  getWorktreeExecutionHostId,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { getHostDisplayLabelOverrides } from '#shared/execution-host/host-setting-overrides'
import CommentMarkdown from '../../comment-markdown/CommentMarkdown'
import { getTranslatedExecutionHostLabel } from '../../../runtime/hosts/display/execution-host-label'
import { MetadataActionIcon } from '../../sidebar/workspace-card/metadata/WorktreeCardMetadataControls'
import StatusIndicator from '../../sidebar/workspace-card/surface/StatusIndicator'
import { EventTime } from '../thread-list/activity-thread-controls'
import {
  activityThreadRowCopy,
  activityThreadRowIdentity,
  activityThreadStatusId,
  threadAgentStateLabel
} from '../threads/activity-thread-presentation'
import { ACTIVITY_THREAD_PREVIEW_MARKDOWN_CLASS } from '../threads/activity-thread-preview-markdown-class'
import type { AgentPaneThread } from '../threads/activity-thread-types'

const STATUS_TEXT_CLASS: Record<AgentListStatus, string> = {
  working: 'text-agent-working-text',
  monitoring: 'text-agent-working-text',
  blocked: 'text-agent-question-text',
  waiting: 'text-agent-question-text',
  permission: 'text-agent-question-text',
  done: 'text-status-success',
  failed: 'text-destructive',
  unverifiable: 'text-status-warning-text',
  unconfirmed: 'text-status-warning-text',
  interrupted: 'text-muted-foreground',
  idle: 'text-muted-foreground'
}

/** The words and marks of a list that names its threads differently from Activity. */
export type ActivityThreadHoverCardFacts = {
  title: React.ReactNode
  workspace?: string
  /** "in …", when its agent runs in another worktree. */
  elsewhere?: string | null
  agent: string
  agentIcon: React.ReactNode
  status: string
  statusClassName?: string
  statusMark: React.ReactNode
}

export function ActivityThreadHoverCardSummary({
  thread,
  facts,
  settings,
  onJumpToWorkspace,
  canJumpToWorkspace
}: {
  thread: AgentPaneThread
  facts?: ActivityThreadHoverCardFacts
  settings: Pick<GlobalSettings, 'hostSettingOverrides'> | null | undefined
  onJumpToWorkspace?: (event: React.MouseEvent) => void
  canJumpToWorkspace?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { worktree, repo } = thread
  const sshTargetLabels = useAppStoreKey('sshTargetLabels')
  const runtimeEnvironments = useAppStoreKey('runtimeEnvironments')
  const executionHostId = getWorktreeExecutionHostId(worktree, repo ?? undefined)
  const { revision, statuses } = useHostAgentCatalogRevision(executionHostId)
  const parsedHost = parseExecutionHostId(executionHostId)
  const hostLabelOverrides = useMemo(() => getHostDisplayLabelOverrides(settings), [settings])
  // The local machine is the default; only another host is worth naming in the preview.
  const remoteHostLabel = useMemo(() => {
    if (!parsedHost || parsedHost.kind === 'local') {
      return null
    }
    const override = hostLabelOverrides.get(executionHostId)
    if (override) {
      return override
    }
    if (parsedHost.kind === 'runtime') {
      const environment = runtimeEnvironments.find((entry) => entry.id === parsedHost.environmentId)
      if (environment?.name) {
        return environment.name
      }
    }
    if (parsedHost.kind === 'ssh') {
      const target = sshTargetLabels.get(parsedHost.targetId)
      if (target) {
        return target
      }
    }
    return getTranslatedExecutionHostLabel(executionHostId)
  }, [executionHostId, hostLabelOverrides, parsedHost, runtimeEnvironments, sshTargetLabels])
  const copy = activityThreadRowCopy(thread, t)
  const taskTitle = facts?.title ?? copy.taskTitle
  const workspaceLabel = facts?.workspace ?? copy.workspaceLabel
  const status = activityThreadStatusId(thread)
  const { showWorkspace } = activityThreadRowIdentity(thread, 'none')
  const agentLabel =
    facts?.agent ??
    recomputeOn([revision, statuses], () =>
      getAgentLabel(thread.agentType, executionHostId, statuses)
    )
  // "main" says nothing without the project; in bare-repo layouts that checkout isn't the main worktree.
  const needsProject = worktree.isMainWorktree || /^(main|master)$/i.test(workspaceLabel)
  const projectLabel = needsProject && showWorkspace ? repo?.displayName : null
  const location = [projectLabel, workspaceLabel, facts?.elsewhere, remoteHostLabel]
    .filter(Boolean)
    .join(' · ')

  const isKnownWorktree = useAppStore((s) =>
    Boolean(s.getKnownWorktreeById(worktree.id, executionHostId))
  )
  const canJump = canJumpToWorkspace ?? isKnownWorktree

  const handleJumpToWorkspace = useCallback(
    (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation()
      if (onJumpToWorkspace) {
        onJumpToWorkspace(event)
      } else {
        const state = useAppStore.getState()
        if (state.getKnownWorktreeById(worktree.id, executionHostId)) {
          state.acknowledgeAgents([thread.paneKey], undefined, 'explicit')
          jumpToWorktreeFromSidebar(worktree.id, { executionHostId })
        }
      }
    },
    [executionHostId, onJumpToWorkspace, thread.paneKey, worktree.id]
  )

  const locationRow = (
    <div className="flex items-start gap-2 text-2xs text-muted-foreground">
      <span
        role="img"
        aria-label={agentLabel}
        title={agentLabel}
        className="inline-flex h-4 w-3.5 shrink-0 items-center justify-center"
      >
        {facts ? (
          facts.agentIcon
        ) : (
          <AgentTypeIcon agentType={thread.agentType} executionHostId={executionHostId} size={12} />
        )}
      </span>
      {/* Why: wrap rather than truncate, so long workspace names stay readable. */}
      <span className="min-w-0 break-words">{location}</span>
    </div>
  )

  const statusMark = facts ? (
    facts.statusMark
  ) : status === 'done' ? (
    <StatusIndicator status="done" showTooltip={false} />
  ) : status === 'working' ? null : (
    <AgentStateDot state={status} size="md" title={null} />
  )

  return (
    <div className={facts ? 'space-y-3' : 'space-y-2'}>
      <div className={facts ? 'space-y-1' : 'space-y-0.5'}>
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 break-words text-[13px] font-semibold leading-5 text-foreground">
            {taskTitle}
          </div>
          {canJump ? (
            <span className="-me-1 -mt-0.5 shrink-0 text-muted-foreground">
              <MetadataActionIcon
                label={t(
                  'auto.components.activity.ActivityThreadHoverCard.jumpToWorkspace',
                  'Jump to workspace'
                )}
                onClick={handleJumpToWorkspace}
              >
                <LocateFixed className="size-3" />
              </MetadataActionIcon>
            </span>
          ) : null}
        </div>
        {facts ? locationRow : null}
        <div
          className={cn(
            'flex items-center text-2xs text-muted-foreground',
            facts ? 'gap-2' : 'gap-1'
          )}
        >
          {facts || statusMark ? (
            <span
              className={cn('inline-flex shrink-0', facts && 'w-3.5 justify-center')}
              aria-hidden
            >
              {statusMark}
            </span>
          ) : null}
          <span className="flex items-center gap-1">
            <span
              className={cn(
                'font-medium',
                facts ? facts.statusClassName : STATUS_TEXT_CLASS[status]
              )}
            >
              {facts?.status ?? threadAgentStateLabel(thread, t)}
            </span>
            <span aria-hidden>·</span>
            <EventTime timestamp={thread.latestTimestamp} compact />
          </span>
        </div>
      </div>

      {thread.responsePreview ? (
        <CommentMarkdown
          content={thread.responsePreview}
          singleTildeStrikethrough={false}
          className={cn(
            'line-clamp-3 break-words text-xs leading-relaxed text-foreground/80',
            ACTIVITY_THREAD_PREVIEW_MARKDOWN_CLASS
          )}
        />
      ) : null}

      {facts ? null : locationRow}
    </div>
  )
}
