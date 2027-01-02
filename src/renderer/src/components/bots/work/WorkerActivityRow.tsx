import { useState } from 'react'
import { FolderInput } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { AgentStateDot, type AgentDotState } from '@/components/agent/status/AgentStateDot'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { NativeChatEventIcon } from '@/components/native-chat/messages/events/NativeChatEventRow'
import { Button } from '@/components/ui/button'
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger
} from '@/components/ui/context-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ActivityRowButton } from './ActivityRowButton'
import { useBotRowCardPlacement } from '../sidebar/rows/use-bot-row-card-placement'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/ui/hover-card'
import { useNow } from '@/lib/window-activity/use-now'
import { useTranslate } from '@/i18n/use-translate'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { selectOrchestrationWorkerWorkspaceLabel } from '@/components/bots/work/orchestration-worker-workspace-label'
import { stopOrchestrationWorker } from '@/lib/stop-orchestration-worker'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  sessionWorkerLook,
  sessionWorkerRestingLabel,
  type SessionWorkerLook
} from '@/components/bots/work/orchestration-session-worker-status'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useWorktreeById } from '@/store/workspaces/selection/use-selected-worktree'
import { unnestWorktrees } from '@/components/sidebar/workspace-actions/parenting/worktree-unnest'
import { useBotHiddenWorktreeIdentities } from '../workspaces/use-bot-listed-worktree-identities'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'
import { formatNativeChatDuration } from '../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import {
  sessionWorkerIsRunning,
  type OrchestrationSessionWorker
} from '../../../../../shared/orchestration-session-workers'
import { useProgressNoteAge } from '@/lib/orchestration-progress-note-label'
import {
  sessionWorkerActivityBadge,
  workerActivityBadgeLabel
} from '../../../../../shared/orchestration/workers/worker-activity-badge'

type WorkerActivityRowProps = {
  dispatchId: string
  title: string
  /** Drawn only without a host record; a recorded worker draws Crew's look from its record. */
  dot: AgentDotState | null
  running: boolean
  /** What started it, as a sentence ("Started by your chat"). */
  origin?: string
  /** The chat it is nested under, named in the hover card in place of `origin`. */
  chat?: string
  /** Set by a row that draws its own state, time and line 2 rather than reading a host record. */
  icon?: React.ReactNode
  meta?: React.ReactNode
  /** Line 2; null for none. */
  detail?: React.ReactNode
  agent?: string
  summary?: string
  /** Nested under its chat in the Chats tree: a lighter title, quieter once finished. */
  nested?: { settled: boolean }
  /** Who answers its `ask`: the bot, or the chat that started it. */
  coordinator: string
  workspaceId: string | null
  /** The host's own record, which carries time, agent and result; absent for an older host. */
  worker: OrchestrationSessionWorker | null
  onOpen?: () => void
  /** Whether this row offers Stop. The Workers island leaves it off for a paired server's chat
   *  by choice (not yet offered there); the bot surfaces offer it for any host. */
  canStop: boolean
  /** The host that owns the worker's Dispatch, where Stop is sent. */
  target: RuntimeClientTarget
  onStopped?: () => void
}

function Elapsed({
  worker,
  look,
  coordinator
}: {
  worker: OrchestrationSessionWorker
  look: SessionWorkerLook
  coordinator: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const open = sessionWorkerIsRunning(worker)
  const counting = open && look.group === 'working'
  const now = useNow(1_000, counting)
  if (open && !counting) {
    return <>{sessionWorkerRestingLabel(look, coordinator)}</>
  }
  // An end the host never recorded (the process just exited) has no honest duration.
  const end = counting ? now : worker.settledAt
  return end === null ? null : (
    <>{formatNativeChatDuration(Math.max(0, (end - worker.startedAt) / 1000), t)}</>
  )
}

function Detail({
  label,
  value,
  wrap
}: {
  label: string
  value: string
  wrap?: boolean
}): React.JSX.Element {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn('min-w-0', wrap ? 'break-words' : 'truncate')}>{value}</dd>
    </>
  )
}

function WorkerPromoteMenuWrap({
  worktree,
  onPromote,
  children
}: {
  worktree: Worktree
  onPromote: () => void
  children: React.ReactElement
}): React.JSX.Element {
  const t = useTranslate()
  const hiddenIdentities = useBotHiddenWorktreeIdentities()
  if (!hiddenIdentities.has(getWorktreeHostIdentity(worktree))) {
    return children
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
      <ContextMenuContent className="w-48">
        <ContextMenuItem onSelect={onPromote}>
          <FolderInput className="size-3.5" />
          {t('bots.workspaces.showInSidebar', 'Show in sidebar')}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

function WorkerPromoteHoverButton({
  worktree,
  promoting,
  onPromote
}: {
  worktree: Worktree
  promoting: boolean
  onPromote: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const hiddenIdentities = useBotHiddenWorktreeIdentities()
  if (!hiddenIdentities.has(getWorktreeHostIdentity(worktree))) {
    return null
  }
  const label = t('bots.workspaces.showInSidebar', 'Show in sidebar')
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label={label}
          disabled={promoting}
          onClick={(event) => {
            event.stopPropagation()
            onPromote()
          }}
        >
          <FolderInput className="size-3" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="left">{label}</TooltipContent>
    </Tooltip>
  )
}

/** One worker in the Activity panel: status, title, time while it works, workspace; hover for details; Stop while it runs. */
export function WorkerActivityRow(props: WorkerActivityRowProps): React.JSX.Element {
  const t = useTranslate()
  const { worker } = props
  const { stopping, stop } = useWorkerStop(
    props.dispatchId,
    props.target,
    props.title,
    props.onStopped
  )
  const [promoting, setPromoting] = useState(false)
  const hideBotCreatedWorkspaces = useAppStoreKey('hideBotCreatedWorkspaces') !== false
  const worktree = useWorktreeById(
    props.workspaceId && !props.workspaceId.startsWith('folder:') ? props.workspaceId : null
  )
  const promotableWorktree =
    hideBotCreatedWorkspaces && worktree && !worktree.isArchived && !worktree.isMainWorktree
      ? worktree
      : null
  const promoteToSidebar = (): void => {
    if (!promotableWorktree || promoting) {
      return
    }
    setPromoting(true)
    void unnestWorktrees([promotableWorktree], appStoreActions.updateWorktreeLineage).finally(
      () => {
        setPromoting(false)
      }
    )
  }
  const workspace = useAppStore((state) =>
    props.workspaceId ? selectOrchestrationWorkerWorkspaceLabel(state, props.workspaceId) : null
  )
  const look = worker ? sessionWorkerLook(worker) : null
  const badge = worker && !props.icon ? sessionWorkerActivityBadge(worker) : null
  const spokenBadge =
    badge && (badge !== 'idle' || look?.waitsOnBackground || props.meta !== undefined)
      ? workerActivityBadgeLabel(badge, t)
      : null
  const showsNote = Boolean(worker?.progressNote && sessionWorkerIsRunning(worker))
  const progressNote = worker?.progressNote && showsNote ? worker.progressNote : undefined
  const progressAge = useProgressNoteAge(worker?.progressUpdatedAt)
  const where = workspace ?? props.origin
  const placement = useBotRowCardPlacement()
  const showStop = props.running && props.canStop
  const rowContent = (
    <div
      className={cn(
        'group/worker flex w-full min-w-0 items-start gap-1 rounded-sm',
        props.onOpen && 'hover:bg-accent has-[[data-state=open]]:bg-accent',
        props.nested && 'relative'
      )}
    >
      <HoverCardTrigger asChild {...placement.trigger}>
        <ActivityRowButton
          disabled={!props.onOpen}
          onClick={props.onOpen}
          nested={props.nested}
          icon={
            props.icon ? (
              props.icon
            ) : badge ? (
              <NativeChatEventIcon
                badge={badge}
                badgeClassName={cn(
                  'bg-background',
                  props.onOpen &&
                    'group-hover/worker:bg-accent group-has-[[data-state=open]]/worker:bg-accent'
                )}
              >
                <AgentTypeIcon agentType={worker?.agent ?? null} size={14} />
              </NativeChatEventIcon>
            ) : look && !(worker?.state === 'working' && look.group === 'working') ? (
              <StatusIndicator status={look.status} />
            ) : props.dot ? (
              <AgentStateDot state={props.dot} />
            ) : null
          }
          title={
            <>
              {props.title || t('bots.activity.worker', 'Worker')}
              {spokenBadge ? <span className="sr-only">{`, ${spokenBadge}`}</span> : null}
            </>
          }
          meta={
            props.meta !== undefined ? (
              props.meta
            ) : worker && look && (look.group !== 'working' || badge) ? (
              <Elapsed worker={worker} look={look} coordinator={props.coordinator} />
            ) : null
          }
          metaClassName={props.meta === undefined ? 'max-w-[60%] truncate' : undefined}
          detail={
            props.detail !== undefined ? (
              props.detail
            ) : (
              <span className="flex min-w-0 text-2xs whitespace-pre text-muted-foreground">
                {/* The short time suffix never shrinks: the workspace gives way first, then the note
                    down to a few characters. */}
                {progressNote ? (
                  <span className="min-w-[4ch] shrink-[100] truncate">{progressNote}</span>
                ) : null}
                {progressNote ? <span className="shrink-0">{` ${progressAge}`}</span> : null}
                {where ? (
                  <span className="min-w-0 shrink-[1000] truncate">
                    {progressNote ? ` · ${where}` : where}
                  </span>
                ) : null}
              </span>
            )
          }
        />
      </HoverCardTrigger>
      {showStop || promotableWorktree ? (
        // Shown on hover, as the row's other actions are; centered on the title's line box.
        <span
          className={cn(
            'mr-1 flex items-center gap-0.5 opacity-0 transition-opacity empty:hidden group-hover/worker:opacity-100 focus-within:opacity-100',
            // Nested rows are narrow: actions cover the time on hover rather than taking width from the title.
            props.nested ? 'absolute top-1.5 right-0 h-4 rounded-sm bg-accent' : 'mt-1.5 h-5'
          )}
        >
          {promotableWorktree ? (
            <WorkerPromoteHoverButton
              worktree={promotableWorktree}
              promoting={promoting}
              onPromote={promoteToSidebar}
            />
          ) : null}
          {showStop ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-label={t('bots.activity.stopWorker', 'Stop {{value0}}', {
                value0: props.title
              })}
              disabled={stopping}
              onClick={stop}
            >
              {t('bots.activity.stop', 'Stop')}
            </Button>
          ) : null}
        </span>
      ) : null}
    </div>
  )
  return (
    <HoverCard openDelay={400} closeDelay={100} {...placement.root}>
      {promotableWorktree ? (
        <WorkerPromoteMenuWrap worktree={promotableWorktree} onPromote={promoteToSidebar}>
          {rowContent}
        </WorkerPromoteMenuWrap>
      ) : (
        rowContent
      )}
      <HoverCardContent {...placement.content} variant="workspace-details">
        <WorkerActivityDetails
          agent={worker?.agent ?? props.agent}
          progressNote={progressNote ? `${progressNote} ${progressAge}` : undefined}
          summary={worker?.summary ?? props.summary}
          chat={props.chat}
          workspaceId={props.workspaceId}
          origin={props.origin}
        />
      </HoverCardContent>
    </HoverCard>
  )
}

/** Stops the worker through `target`, the host that owns its Dispatch; `stopping` while the request is out.
 *  `name` is the worker as its row shows it. */
export function useWorkerStop(
  dispatchId: string,
  target: RuntimeClientTarget,
  name: string,
  onStopped?: () => void
): { stopping: boolean; stop: () => void } {
  const [stopping, setStopping] = useState(false)
  const stop = (): void => {
    setStopping(true)
    void stopOrchestrationWorker(dispatchId, target, name).finally(() => {
      setStopping(false)
      onStopped?.()
    })
  }
  return { stopping, stop }
}

/** A worker's hover card: its agent, result, chat, workspace and branch; `title` first where the
 *  surface that opened it could not show the whole title. */
export function WorkerActivityDetails({
  title,
  agent: agentId,
  progressNote,
  summary,
  chat,
  workspaceId,
  origin
}: {
  title?: string
  agent?: string
  progressNote?: string
  summary?: string
  chat?: string
  workspaceId: string | null
  origin?: string
}): React.JSX.Element {
  const t = useTranslate()
  const workspace = useAppStore((state) =>
    workspaceId ? selectOrchestrationWorkerWorkspaceLabel(state, workspaceId) : null
  )
  const branch = useAppStore((state) =>
    workspaceId ? (findWorktreeById(state, workspaceId)?.branch ?? null) : null
  )
  const agent = agentId ? getAgentLabel(agentId) : null
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
      {title ? <dd className="col-span-2 break-words font-medium">{title}</dd> : null}
      {agent ? <Detail label={t('bots.activity.agent', 'Agent')} value={agent} /> : null}
      {progressNote ? (
        <Detail label={t('bots.activity.progress', 'Progress')} value={progressNote} wrap />
      ) : null}
      {summary ? <Detail label={t('bots.activity.result', 'Result')} value={summary} /> : null}
      {chat ? <Detail label={t('bots.activity.chat', 'Chat')} value={chat} /> : null}
      {workspace ? (
        <Detail label={t('bots.activity.workspace', 'Workspace')} value={workspace} />
      ) : null}
      {branch ? <Detail label={t('bots.activity.branch', 'Branch')} value={branch} /> : null}
      {origin && !chat ? (
        <dd className="col-span-2 truncate text-muted-foreground">{origin}</dd>
      ) : null}
    </dl>
  )
}
