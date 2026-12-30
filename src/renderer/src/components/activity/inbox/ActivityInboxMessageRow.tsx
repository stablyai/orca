import React from 'react'
import { CircleHelp, StickyNote } from 'lucide-react'
import {
  getNotificationWorkspaceLabels,
  workspaceNameOnHost
} from '@/attention/notification-workspace-labels'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { BotItemClampedText } from '@/components/bots/items/comments/BotItemClampedText'
import { useBotHostLabel } from '@/components/bots/hosts/use-bot-host-label'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { revealAgentPane } from '@/lib/workspace/activation/reveal-agent-pane'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { launchModelLabel } from '@/components/agent/agent-launch-model-label'
import { unlistedModelLabel } from '#shared/agent-session/options/model-catalog/model-id-label'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { OwnerMessage } from '#shared/owner-messages/owner-message'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { ActivityInboxRowPickBox, RowTime } from './ActivityInboxRow'
import { useActivityInboxRowControls } from './ActivityInboxRowControls'

export type MessageEntry = Extract<ActivityInboxEntry, { kind: 'message' }>

const BODY_CLASS =
  'text-xs leading-4 text-muted-foreground [&_li]:leading-4 [&_p]:my-1.5 [&_:is(ol,ul)]:my-1.5 [&_:is(strong,b)]:font-medium! [&_:is(strong,b)]:text-foreground/80! [&_:is(h1,h2,h3,h4,h5,h6)]:text-xs!'

function modelLabel(agent: string | null, model: string | null): string | null {
  if (!model) {
    return null
  }
  const listed = agent ? launchModelLabel(agent, model) : undefined
  return listed && listed !== model ? listed : unlistedModelLabel(agent ?? '', model)
}

function openMessageAgent({ worktreeId, paneKey }: OwnerMessage, hostId: ExecutionHostId): void {
  if (!worktreeId) {
    return
  }
  const executionHostId = hostId === LOCAL_EXECUTION_HOST_ID ? null : hostId
  const pane = paneKey ? parsePaneKey(paneKey) : null
  if (!pane || !revealAgentPane({ worktreeId, ...pane, executionHostId })) {
    activateAndRevealWorkspace(worktreeId, executionHostId ? { executionHostId } : undefined)
  }
}

export function ActivityInboxMessageRow({
  entry,
  selected,
  onOpened,
  onOpenThread
}: {
  entry: MessageEntry
  selected: boolean
  onOpened: (entry: MessageEntry) => void
  onOpenThread: (thread: AgentPaneThread) => void
}): React.JSX.Element {
  const { message, thread, hostId, bot } = entry
  const t = useTranslate()
  const controls = useActivityInboxRowControls(entry)
  const computer = useBotHostLabel(hostId)
  const place = useAppStoreFields(workspaceOwnerKeys, (state) => {
    if (!message.worktreeId) {
      return null
    }
    if (hostId !== LOCAL_EXECUTION_HOST_ID) {
      return workspaceNameOnHost(state, message.worktreeId, hostId) ?? null
    }
    const { repoLabel, worktreeLabel } = getNotificationWorkspaceLabels(state, message.worktreeId)
    return repoLabel && repoLabel !== worktreeLabel
      ? `${repoLabel} · ${worktreeLabel}`
      : worktreeLabel
  })
  const agent = message.agent ?? thread?.agentType ?? null
  const source = bot?.name ?? place ?? t('activityInbox.messageFromAgent', 'Agent')
  const model = modelLabel(agent, message.model)
  const question = message.kind === 'question'
  const Icon = question ? CircleHelp : StickyNote
  return (
    <div role="listitem" data-activity-inbox-key={entry.key} className="relative pb-1.5">
      <div
        data-worktree-card-surface="true"
        data-worktree-card-active={selected ? 'primary' : undefined}
        data-worktree-card-v2-active-paint=""
        className="flex flex-col rounded-xl bg-foreground/[0.035] inset-ring inset-ring-border dark:bg-muted"
      >
        <button
          type="button"
          data-activity-inbox-row-button=""
          aria-current={selected ? 'true' : undefined}
          className="flex w-full flex-col gap-1.5 rounded-xl px-3 pt-2.5 pb-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          onClick={() => {
            onOpened(entry)
            if (thread) {
              onOpenThread(thread)
            } else {
              openMessageAgent(message, hostId)
            }
          }}
        >
          <span className="flex h-5 w-full min-w-0 items-center gap-1.5 pr-6 text-2xs leading-4 text-muted-foreground">
            <span
              className={cn(
                'flex size-4 shrink-0 items-center justify-center',
                controls.pick && 'group-data-[picking=true]/inbox:invisible',
                controls.pick?.picked && 'invisible'
              )}
            >
              {bot ? (
                <BotAvatar bot={bot} className="size-4 rounded-full" />
              ) : agent ? (
                <AgentTypeIcon agentType={agent} size={14} />
              ) : (
                <Icon className="size-3.5" aria-hidden />
              )}
            </span>
            <span className="flex h-4 min-w-0 flex-1 flex-wrap content-start items-center overflow-hidden">
              <span
                title={computer ? `${source} · ${computer}` : source}
                className="max-w-full min-w-0 truncate"
              >
                <span className="font-medium text-foreground/80">{source}</span>
                {computer ? ` · ${computer}` : null}
              </span>
              {model ? (
                <span
                  title={model}
                  className="max-w-fit shrink-0 grow basis-16 overflow-hidden text-ellipsis whitespace-pre"
                >
                  {` · ${model}`}
                </span>
              ) : null}
            </span>
            <span className="inline-flex shrink-0 items-center gap-1">
              <Icon className="size-3" aria-hidden />
              {question
                ? t('activityInbox.messageQuestion', 'Question')
                : t('activityInbox.messageNote', 'Note')}
            </span>
            <RowTime timestamp={message.createdAt} read={false} coveredOnHover={false} />
          </span>
          <span className="block min-w-0 text-[13px] font-medium leading-5 text-foreground [overflow-wrap:anywhere]">
            {message.title}
          </span>
        </button>
        {message.body.trim() ? (
          <div className="min-w-0 px-3 pb-2.5 [overflow-wrap:anywhere]">
            <BotItemClampedText
              text={message.body}
              clampClassName="max-h-48"
              clampLines={12}
              markdownClassName={BODY_CLASS}
            />
          </div>
        ) : null}
      </div>
      {controls.pick ? (
        <ActivityInboxRowPickBox pick={controls.pick} className="top-3 left-3" />
      ) : null}
      {controls.actions ? (
        <span className="absolute top-2.5 right-2 inline-flex group-data-[picking=true]/inbox:hidden">
          {controls.actions}
        </span>
      ) : null}
    </div>
  )
}
