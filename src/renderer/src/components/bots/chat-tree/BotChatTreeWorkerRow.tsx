// One worker under its chat in the Chats tab, one line; or a search's worker hit, its chat on line 2.
import { CircleX } from 'lucide-react'
import { AgentStateDot } from '@/components/agent/status/AgentStateDot'
import StatusIndicator from '@/components/sidebar/workspace-card/surface/StatusIndicator'
import { useAppStore } from '@/store'
import { findWorktreeById } from '@/store/github/refresh/worktree-refresh'
import { useNow } from '@/lib/window-activity/use-now'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { botTarget } from '@/lib/bot-hosts'
import { openOrchestrationWorker, revealWorkerPane } from '@/lib/open-orchestration-worker'
import type { Bot } from '#shared/bot-types'
import {
  botChatTreeWorkerHostKey,
  botChatTreeWorkerIsStopped
} from '#shared/bots/chat-tree/bot-chat-live'
import type { BotChatTreeWorker } from '#shared/bots/chat-tree/bot-chat-tree'
import { formatNativeChatDuration } from '#shared/native-chat/transcript/turns/native-chat-turn-status'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId
} from '#shared/execution-host/execution-host'
import { openBotAutomation } from '../automations/bot-automation-open'
import { botMemberReason, botOpensAgentAt } from '@/lib/workspace/ownership/bot-member-limit'
import { useBotHostLabel } from '../hosts/use-bot-host-label'
import { WorkerActivityRow } from '../work/WorkerActivityRow'
import { useBotUsageLimitStopIndex } from '../core/use-bot-usage-limit-stops'
import { UsageLimitStopMark, usageLimitStopMeta } from '../core/BotUsageLimitMark'

export function WorkerStateIcon({
  state
}: {
  state: BotChatTreeWorker['state']
}): React.JSX.Element {
  switch (state) {
    case 'running':
      return <StatusIndicator status="working" showTooltip={false} />
    case 'needs-you':
      return <span className="block size-[7px] rounded-full bg-agent-question" />
    case 'asking-bot':
      // Still and dashed, so it never reads as a chat waiting on you.
      return (
        <span className="block size-2.5 rounded-full border-[1.5px] border-dashed border-agent-working opacity-85" />
      )
    case 'unreachable':
      return <AgentStateDot state="unverifiable" size="md" title={null} />
    case 'done':
      return <AgentStateDot state="done" size="md" title={null} />
    case 'failed':
      return <CircleX className="size-3 text-destructive" aria-hidden />
  }
}

function Elapsed({ worker }: { worker: BotChatTreeWorker }): React.JSX.Element | null {
  const t = useTranslate()
  const counting = worker.state === 'running'
  const now = useNow(1_000, counting)
  const end = counting ? now : worker.settledAt
  return end === undefined ? null : (
    <>{formatNativeChatDuration(Math.max(0, (end - worker.startedAt) / 1000), t)}</>
  )
}

function noteLabel(t: Translate, note: BotChatTreeWorker['note']): string | null {
  switch (note) {
    case 'handed-over':
      return t('bots.chats.handedOver', 'Handed over')
    case 'from-closed-chat':
      return t('bots.chats.fromClosedChat', 'From closed chat')
    case 'automation-terminal':
      return t('bots.chats.automationTerminal', 'Automation run · terminal')
    case undefined:
      return null
  }
}

function Meta({
  bot,
  worker,
  host
}: {
  bot: Bot
  worker: BotChatTreeWorker
  /** The paired server it runs on, by name; null on the bot's own host. */
  host: string | null
}): React.JSX.Element {
  const t = useTranslate()
  if (worker.state === 'unreachable') {
    return (
      <>
        {host
          ? t('bots.chats.cantReachHost', "Can't reach {{host}}", { host })
          : t('bots.chats.statusUnknown', 'Status unknown')}
      </>
    )
  }
  if (worker.state === 'needs-you') {
    return <span className="text-agent-question-text">{t('bots.chats.needsYou', 'Needs you')}</span>
  }
  if (worker.waitsOnBackground) {
    return <>{t('bots.activity.waitsOnBackground', 'Waiting on its background task')}</>
  }
  if (worker.idle) {
    return <>{t('components.native-chat.workerDock.idle', 'Idle')}</>
  }
  if (worker.state === 'asking-bot') {
    return (
      <>
        <span className="@max-[240px]:hidden">
          {t('bots.chats.askingBot', 'Asking {{name}}', { name: bot.name })}
        </span>
        <span className="hidden @max-[240px]:inline">{t('bots.chats.asking', 'Asking')}</span>
      </>
    )
  }
  return <Elapsed worker={worker} />
}

/** Still open: it can be stopped, and its row stays bright. */
export function botChatTreeWorkerRunning(worker: BotChatTreeWorker): boolean {
  return (
    worker.state === 'running' ||
    worker.state === 'needs-you' ||
    worker.state === 'asking-bot' ||
    worker.state === 'unreachable'
  )
}

/** What a click on the worker opens: its automation run, its session, or its pane; nothing to open
 *  when it has none of them. A start that failed before its agent ran has no session, so only a
 *  workspace it left behind opens. */
export function botChatTreeWorkerOpen(
  bot: Bot,
  worker: BotChatTreeWorker
): (() => void) | undefined {
  const { run, dispatchId, worktreeId } = worker
  if (!botOpensAgentAt(bot)) {
    return undefined
  }
  if (run) {
    return () => openBotAutomation(bot.hostId, run.automationId, run.runId)
  }
  if (dispatchId && !worker.neverStarted) {
    const workerHost = parseExecutionHostId(worker.hostId)
    return () =>
      openOrchestrationWorker(
        {
          dispatchId,
          title: worker.title,
          worktreeId: worktreeId ?? null,
          chatSessionId: null,
          host: worker.host,
          ...(worker.host === 'remote' && workerHost?.kind === 'runtime'
            ? { hostEnvironmentId: workerHost.environmentId }
            : {})
        },
        botTarget(bot)
      )
  }
  if (worktreeId) {
    const parsedHost = parseExecutionHostId(worker.hostId)
    const hostId = parsedHost?.kind === 'runtime' ? parsedHost.id : undefined
    return () => revealWorkerPane(worktreeId, worker.paneKey ?? null, hostId)
  }
  return undefined
}

export function BotChatTreeWorkerRow({
  bot,
  worker,
  chat,
  showChat = false,
  settled = false,
  onAfterOpen
}: {
  bot: Bot
  worker: BotChatTreeWorker
  /** The parent chat as the hover card names it. */
  chat: string
  /** Listed apart from its chat, so a second line names it. */
  showChat?: boolean
  /** True when rendered from `chat.finished`, preventing workspace usage-limit stops from applying. */
  settled?: boolean
  onAfterOpen?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const parsedHost = parseExecutionHostId(worker.hostId)
  const hostId = parsedHost?.kind === 'runtime' ? parsedHost.id : undefined
  const host = useBotHostLabel(hostId ?? LOCAL_EXECUTION_HOST_ID)
  const worktreeBranch = useAppStore((state) =>
    worker.worktreeId ? (findWorktreeById(state, worker.worktreeId)?.branch ?? null) : null
  )
  // The chat, a note or host comes first, so it survives truncation.
  const line2 = [
    showChat ? chat : null,
    noteLabel(t, worker.note),
    host ? t('bots.chats.onHost', 'on {{host}}', { host }) : null,
    worker.branch ?? worktreeBranch
  ]
    .filter(Boolean)
    .join(' · ')
  const { dispatchId, worktreeId } = worker
  // Stopped on its usage limit, it reads stopped, never running; settled rows and non-running states never inherit stops.
  const stopIndex = useBotUsageLimitStopIndex()
  const workerStopKey =
    !settled && botChatTreeWorkerIsStopped(worker, stopIndex.byWorkspace, stopIndex.hostId)
      ? botChatTreeWorkerHostKey(worker, stopIndex.hostId)
      : null
  const stop = workerStopKey ? (stopIndex.byWorkspace.get(workerStopKey) ?? null) : null
  const openWorker = botChatTreeWorkerOpen(bot, worker)
  const onOpen =
    openWorker && onAfterOpen
      ? () => {
          openWorker()
          onAfterOpen()
        }
      : openWorker
  const running = botChatTreeWorkerRunning(worker)
  return (
    <WorkerActivityRow
      dispatchId={dispatchId ?? ''}
      title={worker.title}
      dot={null}
      running={running}
      chat={chat}
      coordinator={bot.name}
      workspaceId={worktreeId ?? null}
      worker={null}
      canStop={running && Boolean(dispatchId) && !botMemberReason(bot)}
      target={botTarget(bot)}
      agent={worker.agent}
      summary={worker.summary}
      nested={{ settled: !running }}
      icon={
        stop ? (
          <UsageLimitStopMark stop={stop} />
        ) : worker.waitsOnBackground ? (
          <AgentStateDot state="monitoring" size="md" title={null} />
        ) : worker.idle ? (
          <AgentStateDot state="idle" size="md" title={null} />
        ) : (
          <WorkerStateIcon state={worker.state} />
        )
      }
      meta={
        stop ? (
          usageLimitStopMeta(t, stop, intlLocale)
        ) : (
          <Meta bot={bot} worker={worker} host={host} />
        )
      }
      detail={
        showChat ? (
          <span className="block truncate text-2xs text-muted-foreground">{line2}</span>
        ) : null
      }
      onOpen={onOpen}
    />
  )
}
