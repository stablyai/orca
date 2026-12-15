import { useAppStore } from '@/store/index'
import { Fragment, memo, useContext, useState } from 'react'
import { ChevronRight, ListTodo } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openAgentMessageSender } from '@/lib/agent-session/open/open-agent-message-sender'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { botItemMailOwner, isBotItemMailSource } from '../../../../../../shared/bots/bot-item-owner'
import type {
  AgentMessageSender,
  AgentMessageSource
} from '../../../../../../shared/agent-session/journal/agent-session-message-source'
import {
  foldedMailSenderLabel,
  type FoldedMailCardModel,
  type FoldedMailItem
} from '../../../../../../shared/agent-session/view/messages/folded-mail-card'
import {
  agentMessageHeading,
  agentMessageWaitingQueuedId
} from '../../../../../../shared/agent-session/view/messages/agent-message-presentation'
import { agentMessageTranscriptText } from '../../../../../../shared/agent-session/view/messages/agent-message-display-text'
import { agentMessageSessionWorker } from '../../../../../../shared/agent-session/view/messages/agent-message-dispatch'
import {
  senderActivityBadge,
  sessionWorkerActivityBadge,
  type WorkerActivityBadge
} from '../../../../../../shared/orchestration/workers/worker-activity-badge'
import { useAgentMessageSenderName } from '../agent-senders/native-chat-agent-message-sender-label'
import { useBotItemOwnerName } from '@/lib/bot-item-owner-name'
import {
  useAgentMessageSenderOpens,
  useAgentMessageSenderView
} from '../agent-senders/native-chat-agent-message-sender-view'
import { useNativeChatWorkers } from '../../native-chat-workers-context'
import { NativeChatToolRunWindowContext } from '../../tools/runs/native-chat-tool-run-window-context'
import { NativeChatMarkdown } from '../../markdown/NativeChatMarkdown'
import { NativeChatCodeBlock } from '../../markdown/code/NativeChatCodeBlock'
import { NativeChatWaitingAgentMailActions } from '../../queue/NativeChatWaitingAgentMailActions'
import { NativeChatAgentMessageRow } from './NativeChatAgentMessageRow'
import { FoldedMailIconStack, FoldedMailSenderGlyph } from './NativeChatFoldedMailIcons'
import { agentMessageRowFallback, agentMessageRowLead } from './agent-message-row-lead'

const BOT_ROW_TILE = 'size-4 rounded-full border-0 text-3xs'

type FoldedMailCardProps = {
  message: NativeChatMessage
  from: AgentMessageSource
  folded: FoldedMailCardModel
  worktreeId: string | null
  target?: RuntimeClientTarget
  runtimeContext?: RuntimeFileOperationArgs | null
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
    : sender?.relation === 'worker' || sender?.party.address.startsWith('dispatch:')
      ? senderActivityBadge(view.dot)
      : null
  return <FoldedMailCardContent {...props} badge={badge} />
}

const FoldedMailCardContent = memo(function FoldedMailCardContent({
  message,
  from,
  folded,
  worktreeId,
  target,
  onRefolded,
  badge
}: FoldedMailCardProps & { badge: WorkerActivityBadge | null }): React.JSX.Element {
  const showJson = useAppStore((state) => state.settings?.nativeChatShowMailJson === true)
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
              <Fragment key={shown.party.address}>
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
            <FoldedMailMessageRow
              key={item.messageId}
              from={from}
              item={item}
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
                content={agentMessageTranscriptText(
                  message.blocks,
                  from,
                  message.shortened,
                  showJson
                )}
                variant="document"
                className="text-sm"
                renderCodeBlock={NativeChatCodeBlock}
              />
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

function FoldedMailMessageRow({
  from,
  item,
  worktreeId,
  target,
  fallback,
  isItemMail,
  itemLabel
}: {
  from: AgentMessageSource
  item: FoldedMailItem
  worktreeId: string | null
  target?: RuntimeClientTarget
  fallback: string
  isItemMail: boolean
  itemLabel: string
}): React.JSX.Element {
  const t = useTranslate()
  const { findActive } = useContext(NativeChatToolRunWindowContext)
  const [open, setOpen] = useState(false)
  const resolvedName = useAgentMessageSenderName(item.sender, worktreeId, target)
  const label = isItemMail ? itemLabel : foldedMailSenderLabel(item.sender, resolvedName, fallback)
  const senderOpens = useAgentMessageSenderOpens(item.sender, worktreeId, target)
  const opens = !isItemMail && senderOpens
  const hasBody = item.body.length > 0
  const bodyShown = hasBody && (open || findActive)
  return (
    <div data-testid="folded-mail-item">
      <div
        className={cn(
          'relative flex min-h-6 items-center gap-2 rounded-md px-1.5 py-0.5 text-sm leading-snug',
          hasBody && 'hover:bg-foreground/[0.04]'
        )}
      >
        {hasBody ? (
          <button
            type="button"
            aria-expanded={bodyShown}
            className="absolute inset-0 rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() => setOpen((current) => !current)}
          >
            <span className="sr-only">
              {[label, item.typeLabel, item.subject].filter(Boolean).join(', ')}
            </span>
          </button>
        ) : null}
        <span
          className={cn(
            'relative flex size-4 shrink-0 items-center justify-center',
            hasBody && 'pointer-events-none'
          )}
        >
          {isItemMail ? (
            <ListTodo className="size-3.5 text-chat-foreground-faint" aria-hidden />
          ) : (
            <FoldedMailSenderGlyph
              sender={item.sender}
              worktreeId={worktreeId}
              target={target}
              size={14}
              botTileClassName={BOT_ROW_TILE}
            />
          )}
        </span>
        {opens && worktreeId ? (
          <button
            type="button"
            aria-label={t('components.native-chat.agentMessage.open', 'Open {{name}}', {
              name: label
            })}
            title={label}
            className="relative shrink-0 rounded-sm font-medium whitespace-nowrap text-chat-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            onClick={() =>
              void openAgentMessageSender(
                from,
                item.sender,
                worktreeId,
                target,
                undefined,
                resolvedName
              )
            }
          >
            {label}
          </button>
        ) : (
          <span
            className={cn(
              'relative shrink-0 font-medium whitespace-nowrap text-chat-foreground',
              hasBody && 'pointer-events-none'
            )}
          >
            {label}
          </span>
        )}
        {item.typeLabel ? (
          <span
            className={cn(
              'relative shrink-0 rounded bg-foreground/[0.06] px-1.5 py-px text-2xs leading-4 whitespace-nowrap text-chat-foreground-faint dark:bg-foreground/[0.08]',
              hasBody && 'pointer-events-none'
            )}
          >
            {item.typeLabel}
          </span>
        ) : null}
        {item.subject ? (
          <span
            title={item.subject}
            className={cn(
              'relative min-w-0 flex-1 truncate text-chat-foreground-faint',
              hasBody && 'pointer-events-none'
            )}
          >
            {item.subject}
          </span>
        ) : null}
        {hasBody ? (
          <ChevronRight
            aria-hidden
            className={cn(
              'relative ml-auto pointer-events-none size-3 shrink-0 text-chat-foreground-faint transition-transform dark:opacity-70',
              bodyShown && 'rotate-90'
            )}
          />
        ) : null}
      </div>
      {bodyShown ? (
        <div className="mt-0.5 mb-1 ml-6 rounded-md bg-foreground/[0.035] px-2 py-1.5 text-sm dark:bg-foreground/[0.045]">
          <NativeChatMarkdown
            rowKey={`${item.messageId}:body`}
            content={item.body}
            variant="document"
            className="text-sm"
            renderCodeBlock={NativeChatCodeBlock}
          />
        </div>
      ) : null}
    </div>
  )
}
