import { Fragment, memo } from 'react'
import { ListTodo } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import {
  botItemMailOwner,
  isBotItemMailSource
} from '../../../../../../shared/bots/items/bot-item-owner'
import type {
  AgentMessageSender,
  AgentMessageSource
} from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import {
  foldedMailSenderLabel,
  type FoldedMailCardModel
} from '../../../../../../shared/agent-session/view/messages/folded-mail-card'
import { mailSenderKey } from '../../../../../../shared/agent-session/view/messages/mail-message-sender'
import {
  agentMessageHeading,
  agentMessageWaitingQueuedId
} from '../../../../../../shared/agent-session/view/messages/agent-message-presentation'
import { agentMessageTranscriptText } from '../../../../../../shared/agent-session/view/messages/agent-message-display-text'
import { agentMessageSessionWorker } from '../../../../../../shared/agent-session/view/messages/agent-message-dispatch'
import {
  isWorkerMailSender,
  sessionWorkerActivityBadge,
  unlistedWorkerActivityBadge,
  type WorkerActivityBadge
} from '../../../../../../shared/orchestration/workers/worker-activity-badge'
import { useAgentMessageSenderName } from '@/lib/agent-session/senders/native-chat-agent-message-sender-label'
import { useBotItemOwnerName } from '@/lib/bot-item-owner-name'
import { useAgentMessageSenderView } from '../agent-senders/native-chat-agent-message-sender-view'
import { useNativeChatWorkers } from '../../native-chat-workers-context'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'
import { NativeChatWaitingAgentMailActions } from '../../queue/NativeChatWaitingAgentMailActions'
import { NativeChatMergedAgentMessages } from './NativeChatMergedAgentMessages'
import { NativeChatFoldedMailMessageRow } from './NativeChatFoldedMailMessageRow'
import { NativeChatAgentMessageRow } from './NativeChatAgentMessageRow'
import {
  BOT_ROW_TILE,
  FoldedMailIconStack,
  FoldedMailSenderGlyph
} from './NativeChatFoldedMailIcons'
import { agentMessageRowFallback, agentMessageRowLead } from './agent-message-row-lead'

type FoldedMailCardProps = {
  message: NativeChatMessage
  from: AgentMessageSource
  folded: FoldedMailCardModel
  worktreeId: string | null
  target?: RuntimeClientTarget
  runtimeContext?: RuntimeFileOperationArgs | null
  structuredAttachments?: boolean
  onRefolded: () => void
}

/** A folded burst of orchestration mail: stacked distinct sender icons (capped at 5 + "+N"),
 *  sender names (or first subject + "and N more" for a single sender), and "N messages".
 *  Expanded, every message gets its own row with its sender icon, type and subject. */
export function NativeChatFoldedMailCard(props: FoldedMailCardProps): React.JSX.Element {
  return props.folded.singleSender && !props.message.queued ? (
    <FoldedWorkerMailCard {...props} />
  ) : (
    <FoldedMailCardContent {...props} badge={null} />
  )
}

function FoldedWorkerMailCard(props: FoldedMailCardProps) {
  const worker = agentMessageSessionWorker(props.message, useNativeChatWorkers())
  const sender = props.folded.shownSenders[0]
  const view = useAgentMessageSenderView(
    worker ? undefined : sender,
    props.worktreeId,
    props.target
  )
  const badge = worker
    ? sessionWorkerActivityBadge(worker)
    : isWorkerMailSender(sender)
      ? unlistedWorkerActivityBadge(view.dot)
      : null
  return <FoldedMailCardContent {...props} badge={badge} />
}

const FoldedMailCardContent = memo(function FoldedMailCardContent({
  message,
  from,
  folded,
  runtimeContext,
  structuredAttachments,
  worktreeId,
  target,
  onRefolded,
  badge
}: FoldedMailCardProps & { badge: WorkerActivityBadge | null }): React.JSX.Element {
  const t = useTranslate()
  const heading = agentMessageHeading(from, message)
  const lead = agentMessageRowLead(heading, t)
  const fallback = agentMessageRowFallback(heading, t)
  const waiting = message.queued === true
  const waitingId = agentMessageWaitingQueuedId(message)
  const sender = folded.shownSenders[0]
  const isItemMail = isBotItemMailSource(from)
  const itemOwnerName = useBotItemOwnerName(botItemMailOwner(from), target)
  const itemUpdateLabel = t('bots.items.chat.itemUpdate', 'Item update')
  const countLabel = t('components.native-chat.agentMessage.foldedCount', '{{count}} messages', {
    count: folded.messageCount
  })
  const singleSenderPreview =
    folded.singleSender && folded.firstSubject
      ? t(
          'components.native-chat.agentMessage.foldedSinglePreview',
          '{{subject}}, and {{more}} more',
          {
            subject: folded.firstSubject,
            more: folded.moreMessageCount
          }
        )
      : ''
  const spokenNames = folded.shownSenders
    .map((sender) => foldedMailSenderLabel(sender, sender.name, fallback))
    .join(', ')
    .concat(folded.overflowSenderCount > 0 ? ` +${folded.overflowSenderCount}` : '')

  return (
    <NativeChatAgentMessageRow
      className={waiting ? 'w-full opacity-70' : 'w-full'}
      iconStack={!badge && !isItemMail}
      badge={isItemMail ? null : badge}
      icon={
        isItemMail ? (
          <ListTodo className="size-3.5 text-chat-foreground-faint" aria-hidden />
        ) : badge && sender ? (
          <FoldedMailSenderGlyph
            sender={sender}
            worktreeId={worktreeId}
            target={target}
            size={14}
            botTileClassName={BOT_ROW_TILE}
          />
        ) : (
          <FoldedMailIconStack
            senders={folded.shownSenders}
            overflow={folded.overflowSenderCount}
            worktreeId={worktreeId}
            target={target}
          />
        )
      }
      kind={null}
      lead={
        isItemMail
          ? itemOwnerName
            ? t('bots.items.chat.itemUpdateForBot', 'Item update, for {{name}}', {
                name: itemOwnerName
              })
            : itemUpdateLabel
          : lead
      }
      spokenNames={isItemMail ? '' : spokenNames}
      wideNames={!folded.singleSender}
      names={(spoken) =>
        isItemMail ? (
          itemOwnerName ? (
            <>
              <span aria-hidden="true" className="shrink-0 font-normal text-chat-foreground-faint">
                {t('bots.items.chat.forBotLead', 'For')}
              </span>
              <span
                aria-hidden="true"
                className="min-w-0 truncate"
                data-testid="folded-mail-names"
                title={itemOwnerName}
              >
                {itemOwnerName}
              </span>
            </>
          ) : (
            <span aria-hidden="true" className="min-w-0 truncate" data-testid="folded-mail-names">
              {itemUpdateLabel}
            </span>
          )
        ) : (
          <span
            aria-hidden={!spoken || undefined}
            className="min-w-0 truncate"
            data-testid="folded-mail-names"
          >
            {folded.shownSenders.map((shown, index) => (
              <Fragment key={mailSenderKey(shown)}>
                {index > 0 ? ', ' : null}
                <FoldedMailSenderText
                  sender={shown}
                  worktreeId={worktreeId}
                  target={target}
                  fallback={fallback}
                />
              </Fragment>
            ))}
            {folded.overflowSenderCount > 0 ? (
              <span className="font-normal text-chat-foreground-faint">
                {` +${folded.overflowSenderCount}`}
              </span>
            ) : null}
          </span>
        )
      }
      preview={singleSenderPreview}
      countLabel={countLabel}
      more
      timestamp={waiting ? null : message.timestamp}
      spokenState={
        waiting
          ? t('components.native-chat.agentMessage.row.notSentYet', 'not sent yet')
          : undefined
      }
      action={
        waitingId ? <NativeChatWaitingAgentMailActions queuedMessageId={waitingId} /> : undefined
      }
      disclosureKey={`agent-message:${message.queuedMessageId ?? message.id}`}
      clampDetails={false}
      detailsAreRows
      onOpenChange={(open) => {
        if (!open) {
          requestAnimationFrame(onRefolded)
        }
      }}
      details={
        <div className="flex flex-col gap-0.5 py-0.5" data-testid="folded-mail-list">
          {folded.items.map((item) => (
            <NativeChatFoldedMailMessageRow
              key={item.messageId}
              from={from}
              item={item}
              attachmentTarget={structuredAttachments ? runtimeContext?.target : undefined}
              worktreeId={worktreeId}
              target={target}
              fallback={fallback}
              isItemMail={isItemMail}
              itemLabel={itemOwnerName ?? itemUpdateLabel}
            />
          ))}
          {!folded.hasSubjects ? (
            <div className="mt-1 rounded-md bg-foreground/[0.035] px-2 py-1.5 text-sm dark:bg-foreground/[0.045]">
              <NativeChatMarkdown
                rowKey={message.id}
                content={agentMessageTranscriptText(message.blocks, from, message.shortened)}
                variant="document"
                className="text-sm"
                renderCodeBlock={NativeChatCodeBlock}
              />
            </div>
          ) : null}
          {message.mergedEvents?.length ? (
            <div className="space-y-1 px-1.5 pt-1" data-testid="folded-mail-merged">
              <NativeChatMergedAgentMessages merged={message.mergedEvents} newerLead={lead} />
            </div>
          ) : null}
        </div>
      }
    />
  )
})

function FoldedMailSenderText({
  sender,
  worktreeId,
  target,
  fallback
}: {
  sender: AgentMessageSender
  worktreeId: string | null
  target?: RuntimeClientTarget
  fallback: string
}): React.JSX.Element {
  const resolved = useAgentMessageSenderName(sender, worktreeId, target)
  return <>{foldedMailSenderLabel(sender, resolved, fallback)}</>
}
