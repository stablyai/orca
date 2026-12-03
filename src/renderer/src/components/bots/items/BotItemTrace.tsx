import { useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { Bot } from '../../../../../shared/bot-types'
import { botItemQuestionLine } from '../../../../../shared/bots/bot-item-ask'
import { botItemWorkerRow } from '../../../../../shared/bots/bot-item-link-rows'
import {
  type botItemTrace,
  botItemTraceWorkerState,
  type BotItemTraceWorker
} from '../../../../../shared/bots/bot-item-trace'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { openBotAutomation } from '../bot-automation-open'
import { botChatTreeWorkerOpen } from '../BotChatTreeWorkerRow'
import { openBotSession } from '../bot-session-open'
import { BotItemQuickReply } from './BotItemQuickReply'

function workerStatus(worker: BotItemTraceWorker, t: Translate): string {
  switch (botItemTraceWorkerState(worker)) {
    case 'working':
      return t('bots.items.trace.running', 'Running')
    case 'completed':
      return t('bots.items.trace.completed', 'Finished')
    case 'stopped':
      return t('bots.items.trace.stopped', 'Stopped')
    case 'interrupted':
      return t('bots.items.trace.interrupted', 'Interrupted')
    case 'never-started':
      return t('bots.items.trace.neverStarted', 'Never started')
    case 'failed':
      return t('bots.items.trace.failed', 'Failed')
    case 'missing':
      return t('bots.items.trace.missing', 'Missing')
    case 'unknown':
      return t('bots.items.trace.unknown', 'Status unknown')
  }
}

function TraceLine({
  label,
  value,
  title,
  emphasis,
  onOpen,
  tabbable,
  action
}: {
  label: string
  value: string
  title?: string
  emphasis?: string
  onOpen?: () => void
  tabbable?: boolean
  action?: React.ReactNode
}): React.JSX.Element {
  return (
    <div className="flex min-w-0 items-center gap-1.5 text-xs leading-5">
      <dt className="shrink-0 text-muted-foreground">{label}</dt>
      <dd className={cn('min-w-0 truncate', emphasis)} title={title}>
        {onOpen ? (
          <button
            type="button"
            tabIndex={tabbable ? undefined : -1}
            className="block max-w-full cursor-pointer truncate rounded-sm text-left underline decoration-muted-foreground/50 underline-offset-2 hover:decoration-current focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
            onClick={onOpen}
          >
            {value}
          </button>
        ) : (
          value
        )}
      </dd>
      {action && <dd className="ml-auto shrink-0">{action}</dd>}
    </div>
  )
}

export function BotItemTrace({
  bot,
  item,
  trace,
  tabbable,
  onOpenItem
}: {
  bot: Bot
  item: BotItem
  trace: ReturnType<typeof botItemTrace>
  tabbable: boolean
  onOpenItem: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { wait, executor, linkedCount, needsBotCheck } = trace
  const targetName = executor?.title ?? executor?.ref ?? (wait.kind === 'dispatch' ? wait.ref : '')
  const state = executor ? botItemTraceWorkerState(executor) : 'missing'
  const failedDispatch =
    wait.kind === 'dispatch' || (item.status === 'working' && executor)
      ? (executor?.latest ?? executor?.ref ?? (wait.kind === 'dispatch' ? wait.ref : null))
      : null
  const replyAssignment =
    failedDispatch &&
    (state === 'failed' ||
      state === 'stopped' ||
      state === 'interrupted' ||
      state === 'never-started' ||
      state === 'missing')
      ? {
          id: failedDispatch,
          name: targetName,
          unavailable: state === 'never-started' || state === 'missing'
        }
      : null
  const hasWorkerTarget = wait.kind === 'dispatch' || executor !== undefined
  const status = executor ? workerStatus(executor, t) : t('bots.items.trace.missing', 'Missing')
  const executorText = hasWorkerTarget
    ? t('bots.items.trace.executorStatus', '{{status}} · {{name}}', { name: targetName, status })
    : linkedCount > 1
      ? t('bots.items.trace.multiple', '{{count}} linked workers', { count: linkedCount })
      : t('bots.items.trace.unconfirmed', 'Unconfirmed')
  const openWorker =
    executor && executor.state !== 'missing'
      ? botChatTreeWorkerOpen(bot, botItemWorkerRow(executor))
      : undefined
  const note = item.wait?.text
  let waitText: string
  let openWait: (() => void) | undefined
  switch (wait.kind) {
    case 'dispatch':
      waitText = targetName
      openWait = openWorker
      break
    case 'automation': {
      const name = wait.automation?.name ?? wait.ref
      waitText = wait.automation?.active
        ? name
        : t('bots.items.trace.executorStatus', '{{status}} · {{name}}', {
            name,
            status: wait.automation?.name
              ? t('bots.items.trace.inactive', 'Inactive')
              : t('bots.items.trace.missing', 'Missing')
          })
      if (wait.automation?.name) {
        openWait = () => openBotAutomation(bot.hostId, wait.ref, null)
      }
      break
    }
    case 'owner': {
      const question = item.question
      const prompt = question?.decisions?.[0]?.question || question?.gist || question?.text
      waitText =
        (prompt && botItemQuestionLine(prompt)) || t('bots.items.trace.yourReply', 'Your reply')
      openWait = onOpenItem
      break
    }
    case 'external':
      waitText = t('bots.items.trace.external', 'External · {{note}}', { note: note ?? '' })
      break
    case 'usage-limit':
      waitText = note ?? t('bots.items.trace.usageLimit', 'Model usage limit')
      break
    case 'unverified':
      waitText = note
        ? t('bots.items.trace.unverifiedNote', 'Unverified · {{note}}', { note })
        : t('bots.items.trace.unverified', 'Target unverified')
      break
    case 'none':
      waitText = t('bots.items.trace.noWait', 'No wait recorded')
      break
  }
  const chat =
    item.chat.kind === 'home'
      ? t('bots.items.homeChat', 'Home Chat')
      : (item.chat.title ?? t('bots.items.chatFallback', 'Chat'))
  const owner =
    wait.kind === 'owner'
      ? t('bots.items.trace.replyNeeded', 'Reply needed')
      : needsBotCheck
        ? t('bots.items.trace.botCheck', 'No request · Bot to check')
        : t('bots.items.trace.noRequest', 'No action requested')
  const deliverable = item.doneMeans?.trim() || t('bots.items.trace.noDeliverable', 'Not specified')
  return (
    <dl data-bot-item-trace="" className="min-w-0">
      <TraceLine
        label={t('bots.items.trace.executor', 'Executor')}
        value={executorText}
        title={executor?.reason || executorText}
        emphasis={
          (wait.kind === 'dispatch' && needsBotCheck) ||
          (executor &&
            botItemTraceWorkerState(executor) !== 'working' &&
            botItemTraceWorkerState(executor) !== 'completed')
            ? 'text-destructive'
            : undefined
        }
        onOpen={wait.kind === 'dispatch' ? undefined : openWorker}
        tabbable={tabbable}
      />
      <TraceLine
        label={t('bots.items.trace.waitingFor', 'Waiting for')}
        value={waitText}
        title={
          (wait.kind === 'dispatch' || wait.kind === 'automation') && note
            ? `${waitText}\n${note}`
            : waitText
        }
        emphasis={
          needsBotCheck &&
          (wait.kind === 'dispatch' || wait.kind === 'automation' || wait.kind === 'unverified')
            ? 'text-destructive'
            : undefined
        }
        onOpen={openWait}
        tabbable={tabbable}
      />
      <TraceLine
        label={t('bots.items.trace.deliverable', 'Deliverable')}
        value={deliverable}
        title={deliverable}
      />
      <TraceLine
        label={t('bots.items.trace.owner', 'Owner')}
        value={owner}
        title={owner}
        emphasis={wait.kind === 'owner' ? 'text-agent-question font-medium' : undefined}
        action={
          <BotItemQuickReply
            bot={bot}
            assignment={replyAssignment}
            originalSessionId={item.chat.gone ? undefined : item.chat.id}
            originalName={chat}
            tabbable={tabbable}
          />
        }
      />
      <TraceLine
        label={t('bots.items.trace.session', 'Session')}
        value={item.chat.gone ? t('bots.items.trace.sessionMissing', 'Chat unavailable') : chat}
        title={item.chat.gone ? chat : undefined}
        onOpen={item.chat.gone ? undefined : () => openBotSession(bot, item.chat.id)}
        tabbable={tabbable}
      />
    </dl>
  )
}
