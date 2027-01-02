import { reportLimitRun } from './observation/limit-continuation'
import type { Automation, AutomationBotResultsTo } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { Bot } from '#shared/bot-types'
import type { BotRunCompletion } from '../bots/runs/bot-run-results'
import type { BotRunSend, BotTurnWatch } from '../bots/runs/bot-run-turn-watch'
import type { ConversationKey } from '../external-conversations/external-conversation-types'
import type { BotAutomationSessions, BotRunResults } from './bot-automation-launch'
import { awakeNow } from '../power/awake-clock'
import { AutomationLaunchWithdrawnError } from './launch/automation-launch-gate'

export type WatchBotRunDelivery = {
  turns: BotTurnWatch
  send: BotRunSend
  results: Pick<BotRunResults, 'deliver'>
  sessions: Pick<BotAutomationSessions, 'release'>
  automation: Automation
  run: AutomationRun
  bot: Bot
  runsIn: 'new' | 'chat'
  resultsTo: AutomationBotResultsTo
  threadPost?: ConversationKey
  ownsConversation: boolean
  isOpen?: () => boolean
  signal?: AbortSignal
}

/** Watches a bot run's turn to its end, delivers its result, and releases a run-owned chat. */
export async function watchAndDeliverBotRun({
  turns,
  send,
  results,
  sessions,
  automation,
  run,
  bot,
  runsIn,
  resultsTo,
  threadPost,
  ownsConversation,
  isOpen,
  signal
}: WatchBotRunDelivery): Promise<BotRunCompletion> {
  const onAbort = (): void => turns.dispose()
  signal?.addEventListener('abort', onAbort, { once: true })
  let completionSucceeded: boolean | undefined
  try {
    if (signal?.aborted) {
      turns.dispose()
      signal.throwIfAborted()
    }
    const ranFor = Date.now() - (run.dispatchedAt ?? run.createdAt)
    const { claudeChatTurn, ...ended } = await turns.next(send, {
      unprovenUntil: awakeNow() + 6 * 60 * 60 * 1000 - ranFor,
      includeClaudeUsage: runsIn === 'chat'
    })
    signal?.throwIfAborted()
    // A run that timed out before its prompt landed has already failed; nothing posts for it.
    if (isOpen && !isOpen()) {
      return {
        status: 'dispatch_failed',
        error: new AutomationLaunchWithdrawnError().message
      }
    }
    const delivered = await results.deliver({
      automation,
      run,
      bot,
      target: {
        runsIn,
        resultsTo,
        // The choice the run was made with: an edit since then is for later runs.
        letBotReact:
          (run.resultsTo ?? automation.bot?.resultsTo) !== 'thread' &&
          automation.bot?.letBotReact === true,
        ...(threadPost ? { threadPost } : {})
      },
      sessionId: send.sessionId,
      ended,
      signal
    })
    if (ended.followedLimit) {
      const answered = 'outcome' in ended && ended.outcome === 'success'
      reportLimitRun(
        bot.agent,
        'bot',
        delivered.status === 'completed' ? 'completed' : answered ? 'not_delivered' : 'failed',
        ended.followedLimit
      )
    }
    completionSucceeded = 'outcome' in ended ? delivered.status === 'completed' : undefined
    if (completionSucceeded && !ended.followedLimit && claudeChatTurn) {
      return { ...delivered, claudeChatTurn }
    }
    return delivered
  } finally {
    signal?.removeEventListener('abort', onAbort)
    // Only a conversation the run started is its own to release.
    if (ownsConversation && !signal?.aborted) {
      // Each event is its own work, also when Run now replays it: no other run supersedes it.
      const reconcile =
        resultsTo !== 'thread' && !run.event && completionSucceeded !== undefined
          ? {
              automationId: automation.id,
              bot,
              scheduledFor: run.scheduledFor,
              rerun: run.rerun !== undefined,
              succeeded: completionSucceeded
            }
          : undefined
      void sessions.release(send.sessionId, reconcile)
    }
  }
}
