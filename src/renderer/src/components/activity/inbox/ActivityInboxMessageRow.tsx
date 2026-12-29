import React from 'react'
import { CircleHelp, StickyNote } from 'lucide-react'
import { isOwnerMessageWebClient } from '@/lib/owner-messages/owner-message-hosts'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import {
  MESSAGE_SOURCE_KEYS,
  selectMessageHostId,
  selectProvenMessageHostId,
  selectMessageSourceLabel
} from './activity-inbox-message-source'
import { activityInboxModelLabel } from './activity-inbox-model-label'
import { ActivityInboxRowPickBox, RowTime } from './ActivityInboxRow'
import { ActivityQuestionReplies } from './ActivityQuestionReplies'
import { useActivityInboxRowControls } from './ActivityInboxRowControls'
import { AgentTypeMark } from './ActivityInboxThreadMarks'
import { openOwnerMessageAgent } from './open-owner-message-agent'
import type { MessageEntry } from './activity-inbox-message-entries'
import { ActivityInboxMessageBody } from './ActivityInboxMessageBody'

const BODY_CLASS =
  'text-xs leading-4 text-muted-foreground [&_li]:leading-4 [&_p]:my-1.5 [&_:is(ol,ul)]:my-1.5 [&_:is(strong,b)]:font-medium! [&_:is(strong,b)]:text-foreground/80! [&_:is(h1,h2,h3,h4,h5,h6)]:text-xs!'

function useMessagePlace({ message, thread, host }: MessageEntry): {
  place: string | null
  fileHostId: MessageEntry['host']['hostId'] | null
} {
  const { worktreeId } = message
  const local = host.hostId === LOCAL_EXECUTION_HOST_ID
  const place = useAppStoreFields(MESSAGE_SOURCE_KEYS, (s) => {
    if (!worktreeId) {
      return null
    }
    const hostId = local ? selectMessageHostId(s, worktreeId, thread) : host.hostId
    return hostId ? selectMessageSourceLabel(s, worktreeId, hostId) : null
  })
  const fileHostId = useAppStoreFields(MESSAGE_SOURCE_KEYS, (s) =>
    worktreeId && local ? selectProvenMessageHostId(s, worktreeId, thread) : host.hostId
  )
  return { place, fileHostId }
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
  const { message, thread, host, bot } = entry
  const t = useTranslate()
  const controls = useActivityInboxRowControls(entry)
  const { place, fileHostId } = useMessagePlace(entry)
  const agent = message.agent ?? thread?.agentType ?? null
  const source = bot?.name ?? place ?? t('activityInbox.messageFromAgent', 'Agent')
  const model = activityInboxModelLabel({ agent, model: message.model })
  const computer = isOwnerMessageWebClient() ? null : host.name
  const question = message.kind === 'question'
  const Icon = question ? CircleHelp : StickyNote
  const kind = question
    ? t('activityInbox.messageQuestion', 'Question')
    : t('activityInbox.messageNote', 'Note')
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
              openOwnerMessageAgent(message, host.hostId)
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
                <AgentTypeMark agentType={agent} size={14} />
              ) : (
                <Icon className="size-3.5" aria-hidden />
              )}
            </span>
            {/* The model wraps out of sight before it costs the source any width. */}
            <span className="flex h-4 min-w-0 flex-1 flex-wrap content-start items-center overflow-hidden">
              <span title={source} className="max-w-full min-w-0 truncate">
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
              {kind}
            </span>
            <RowTime timestamp={message.createdAt} read={false} coveredOnHover={false} />
          </span>
          <span className="block min-w-0 text-[13px] font-medium leading-5 text-foreground [overflow-wrap:anywhere]">
            {message.title}
          </span>
        </button>
        {message.body.trim() ? (
          <div className="min-w-0 px-3 pb-2.5 [overflow-wrap:anywhere]">
            <ActivityInboxMessageBody
              text={message.body}
              worktreeId={message.worktreeId}
              hostId={fileHostId}
              markdownClassName={BODY_CLASS}
            />
          </div>
        ) : null}
        {question ? (
          <div className="min-w-0 px-3 pb-2.5">
            <ActivityQuestionReplies question={message} hostId={host.hostId} />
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
