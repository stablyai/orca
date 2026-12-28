// What an agent wrote for its owner, as a card: who wrote it, its title, the whole text, then a
// question's answer field. A note stays until it is read.
import React, { useMemo } from 'react'
import { CircleHelp, StickyNote } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { useBots, useBotsEnabled } from '@/lib/bot-catalog'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { useWorktreeBot } from '@/components/bots/workspaces/use-worktree-bot'
import { AgentTypeIcon } from '@/components/agent/icons/agent-type-icon'
import { BotAvatar } from '@/components/bots/avatars/BotAvatar'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { ownerMessageDisplayText } from '#shared/owner-messages/owner-message-display-text'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import type { AgentPaneThread } from '../threads/activity-thread-types'
import {
  MESSAGE_SOURCE_KEYS,
  selectMessageHostId,
  selectProvenMessageHostId,
  selectMessageSourceLabel
} from './activity-inbox-message-source'
import { activityInboxModelLabel } from './activity-inbox-model-label'
import { RowTime } from './ActivityInboxRow'
import { ActivityQuestionReplies } from './ActivityQuestionReplies'
import { useActivityInboxRowControls } from './ActivityInboxRowControls'
import { openOwnerMessageAgent } from './open-owner-message-agent'
import type { MessageEntry } from './activity-inbox-message-entries'
import { ActivityInboxMessageBody } from './ActivityInboxMessageBody'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'

// Session History's preview type: muted 12px, headings at body size.
const BODY_CLASS =
  'text-[12px] leading-4 text-muted-foreground [&_li]:leading-4 [&_p]:my-1.5 [&_:is(ol,ul)]:my-1.5 [&_:is(strong,b)]:font-medium! [&_:is(strong,b)]:text-foreground/80! [&_:is(h1,h2,h3,h4,h5,h6)]:text-[12px]!'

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
  const { message, thread, host } = entry
  const { worktreeId } = message
  const t = useTranslate()
  const controls = useActivityInboxRowControls(entry)
  // This computer's message names a workspace here or over SSH; a server's names one of its own.
  const hostId = useAppStoreFields(MESSAGE_SOURCE_KEYS, (s) =>
    !worktreeId
      ? null
      : host.hostId === LOCAL_EXECUTION_HOST_ID
        ? selectMessageHostId(s, worktreeId, thread)
        : host.hostId
  )
  // A file opens only on a computer proven to hold it.
  const fileHostId = useAppStoreFields(MESSAGE_SOURCE_KEYS, (s) =>
    worktreeId && host.hostId === LOCAL_EXECUTION_HOST_ID
      ? selectProvenMessageHostId(s, worktreeId, thread)
      : host.hostId
  )
  const place = useAppStoreFields(MESSAGE_SOURCE_KEYS, (s) =>
    worktreeId && hostId ? selectMessageSourceLabel(s, worktreeId, hostId) : null
  )
  const botsEnabled = useBotsEnabled()
  const bots = useBots(botsEnabled)
  // The bot's own home, else one nested under it.
  const nestedBot = useWorktreeBot(
    { id: worktreeId ?? '', hostId: hostId ?? undefined },
    botsEnabled
  )
  const bot = findBotByWorkspace(bots, worktreeId, hostId ?? undefined) ?? nestedBot
  const agent = message.agent ?? thread?.agentType ?? null
  const source = bot?.name ?? place ?? t('activityInbox.messageFromAgent', 'Agent')
  const model = activityInboxModelLabel({ agent, model: message.model })
  // Another computer's message names it; a paired web window shows its server's alone.
  const computer = isWebClientLocation() ? null : host.name
  const question = message.kind === 'question'
  const Icon = question ? CircleHelp : StickyNote
  const kind = question
    ? t('activityInbox.messageQuestion', 'Question')
    : t('activityInbox.messageNote', 'Note')
  const body = useMemo(() => ownerMessageDisplayText(message.body), [message.body])
  return (
    <div role="listitem" data-activity-inbox-key={entry.key} className="relative pb-1.5">
      <div
        data-worktree-card-surface="true"
        data-worktree-card-active={selected ? 'primary' : undefined}
        data-worktree-card-v2-active-paint=""
        className="flex flex-col rounded-[12px] bg-foreground/[0.035] inset-ring inset-ring-border dark:bg-muted"
      >
        <button
          type="button"
          data-activity-inbox-row-button=""
          aria-current={selected ? 'true' : undefined}
          className="flex w-full flex-col gap-1.5 rounded-[12px] px-3 pt-2.5 pb-1.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring/50"
          onClick={() => {
            onOpened(entry)
            if (thread) {
              onOpenThread(thread)
            } else {
              openOwnerMessageAgent(message, host.hostId)
            }
          }}
        >
          <span className="flex h-5 w-full min-w-0 items-center gap-1.5 pr-6 text-[11px] leading-4 text-muted-foreground">
            <span className="flex size-4 shrink-0 items-center justify-center">
              {bot ? (
                <BotAvatar bot={bot} className="size-4 rounded-full" />
              ) : agent ? (
                <span
                  role="img"
                  aria-label={formatAgentTypeLabel(agent)}
                  title={formatAgentTypeLabel(agent)}
                  className="inline-flex"
                >
                  <AgentTypeIcon agentType={agent} size={14} />
                </span>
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
        {body.trim() ? (
          <div className="min-w-0 px-3 pb-2.5 [overflow-wrap:anywhere]">
            <ActivityInboxMessageBody
              text={body}
              worktreeId={worktreeId}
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
      {controls.actions ? (
        <span className="absolute top-2.5 right-2 inline-flex">{controls.actions}</span>
      ) : null}
    </div>
  )
}
