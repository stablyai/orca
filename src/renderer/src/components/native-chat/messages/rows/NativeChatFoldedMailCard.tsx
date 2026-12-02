import { Fragment, memo, useContext, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { openAgentMessageSender } from '@/lib/agent-session/open/open-agent-message-sender'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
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
  const t = useTranslate()
  const heading = agentMessageHeading(from, message)
  const lead = agentMessageRowLead(heading, t)
  const fallback = agentMessageRowFallback(heading, t)
  const waiting = message.queued === true
  const waitingId = agentMessageWaitingQueuedId(message)
  const sender = folded.shownSenders[0]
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
  const senderNames = (
    <FoldedMailSenderNames
      senders={folded.shownSenders}
      worktreeId={worktreeId}
      target={target}
      fallback={fallback}
    />
  )
  return (
    <NativeChatAgentMessageRow
      className={waiting ? 'w-full opacity-70' : 'w-full'}
      iconStack={!badge}
      badge={badge}
      icon={
        badge && sender ? (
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
      lead={lead}
      spokenNames={
        <>
          {senderNames}
          {folded.overflowSenderCount > 0 ? ` +${folded.overflowSenderCount}` : null}
        </>
      }
      wideNames={!folded.singleSender}
      names={(spoken) => (
        <span
          aria-hidden={!spoken || undefined}
          className="min-w-0 truncate"
          data-testid="folded-mail-names"
        >
          {senderNames}
          {folded.overflowSenderCount > 0 ? (
            <span className="font-normal text-chat-foreground-faint">
              {` +${folded.overflowSenderCount}`}
            </span>
          ) : null}
        </span>
      )}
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
        </div>
      }
    />
  )
})

/** Shown senders' live names, comma-joined; drawn and spoken alike so both follow a rename. */
function FoldedMailSenderNames({
  senders,
  worktreeId,
  target,
  fallback
}: {
  senders: readonly AgentMessageSender[]
  worktreeId: string | null
  target?: RuntimeClientTarget
  fallback: string
}): React.JSX.Element {
  return (
    <>
      {senders.map((sender, index) => (
        <Fragment key={sender.party.address}>
          {index > 0 ? ', ' : null}
          <FoldedMailSenderText
            sender={sender}
            worktreeId={worktreeId}
            target={target}
            fallback={fallback}
          />
        </Fragment>
      ))}
    </>
  )
}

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
  fallback
}: {
  from: AgentMessageSource
  item: FoldedMailItem
  worktreeId: string | null
  target?: RuntimeClientTarget
  fallback: string
}): React.JSX.Element {
  const t = useTranslate()
  const { findActive } = useContext(NativeChatToolRunWindowContext)
  const [open, setOpen] = useState(false)
  const resolvedName = useAgentMessageSenderName(item.sender, worktreeId, target)
  const label = foldedMailSenderLabel(item.sender, resolvedName, fallback)
  const opens = useAgentMessageSenderOpens(item.sender, worktreeId, target)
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
          <FoldedMailSenderGlyph
            sender={item.sender}
            worktreeId={worktreeId}
            target={target}
            size={14}
            botTileClassName={BOT_ROW_TILE}
          />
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
