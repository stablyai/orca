// An automation run's own chat as a run session: what its agent does now, whether a person typed in
// it or has it on screen, and closing it the way its tab's close button does.
import type { Automation } from '../../../shared/automations/automation-definition'
import {
  isFinalAutomationRunStatus,
  type AutomationRun
} from '../../../shared/automations/history/automation-run'
import type {
  AutomationRunSessionClosedReason,
  ObservedRunSession
} from '../../../shared/automations/history/automation-run-session'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { closeChatTab } from '../../runtime/agent-session/lifecycle/chat-tab-close'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  lineageLiveSession,
  readAgentSessionRecordStore
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabClosedCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'

export type RunChat = AutomationRun & { chatSessionId: string }

/** The run chats the retention sweep keeps on the run session timers. */
export type RunChatSessions = {
  /** A chat the run started for itself, still open on its timers. */
  owns: (run: AutomationRun) => run is RunChat
  observe: (run: RunChat) => ObservedRunSession
  viewedNow: (run: RunChat) => boolean
  /** False once its tab is closed. */
  open: (run: RunChat) => boolean
  /** `observed`: what the close was decided on; a chat that changed since keeps running. */
  close: (
    run: RunChat,
    reason: AutomationRunSessionClosedReason,
    observed: ObservedRunSession
  ) => Promise<boolean>
  /** Why a chat that closed without the sweep closed, if a run's timer asked for it. */
  closedReason: (run: RunChat) => AutomationRunSessionClosedReason | undefined
}

export function isChatRun(run: AutomationRun): run is RunChat {
  return run.sessionKind === 'chat' && typeof run.chatSessionId === 'string'
}

/** A run that opened a new chat: not a bot's, not one reusing the automation's chat, not a turn
 *  in someone else's chat. */
export function automationOwnsRunChat(
  run: AutomationRun,
  automation: Automation | undefined
): run is RunChat {
  return (
    isChatRun(run) &&
    run.session?.phase !== 'closed' &&
    run.handledInTurn !== true &&
    automation !== undefined &&
    !automation.bot &&
    !automation.reuseSession
  )
}

function liveSession(sessionId: string): string {
  const records = readAgentSessionRecordStore()
  return (records && lineageLiveSession(records, sessionId)?.sessionId) ?? sessionId
}

// Messages this process saw the chat take before the sweep first looked: at most the run's own
// prompt, and only when this process sent it (admitted sends are counted in memory), so a message a
// person sent before that look still counts as theirs. The sweep saves `interactive` on its next
// tick (each minute), so only a restart inside that minute can miss a message.
// An entry goes once the chat closes, by the sweep or by hand.
const runOwnSends = new Map<string, number>()
const processStartedAt = Date.now() - process.uptime() * 1000

function typedSinceFirstSight(run: RunChat, sessionId: string): boolean {
  const count = getStructuredAgentSessionHost()?.deps.store.admittedSendCount(sessionId) ?? 0
  let own = runOwnSends.get(sessionId)
  if (own === undefined) {
    own = (run.startedAt ?? run.createdAt) >= processStartedAt ? Math.min(count, 1) : 0
    runOwnSends.set(sessionId, own)
  }
  return count > own
}

/** Working, waiting on a prompt for you, or idle; a message a person sent makes it theirs. */
export function observeRunChat(run: RunChat): ObservedRunSession {
  const live = liveSession(run.chatSessionId)
  const work = getStructuredAgentSessionHost()?.publishedWork(live)
  // Without a published state a saved idle or waiting timer stands, as for a terminal run.
  const saved = run.session?.phase === 'idle' || run.session?.phase === 'waiting'
  // A running turn stopped at a prompt waits for you, as the shared status shows it.
  const phase = work?.actionablePrompts.length
    ? 'waiting'
    : work?.working
      ? 'working'
      : work || (!saved && isFinalAutomationRunStatus(run.status))
        ? 'idle'
        : null
  // When it entered the phase: a new turn or prompt moves it, so its timer starts again.
  const latest = work?.latestTurn
  const since =
    phase === 'idle' && latest
      ? // Without an end time the timer starts when first seen idle, never at the turn's start.
        (latest.turn.completedAt ?? null)
      : phase === 'waiting' && work
        ? Math.min(...work.actionablePrompts.map((prompt) => prompt.observedAt))
        : null
  return { phase, since, typedByUser: typedSinceFirstSight(run, live) }
}

export function runChatViewedNow(run: RunChat): boolean {
  const host = getStructuredAgentSessionHost()
  return (host?.reads.subscriberCount(liveSession(run.chatSessionId)) ?? 0) > 0
}

/** False once its tab is closed; without a host or records Orca can't tell, so it stays tracked. */
export function runChatOpen(run: RunChat): boolean {
  const records = readAgentSessionRecordStore()
  if (!getStructuredAgentSessionHost() || !records) {
    return true
  }
  const live = liveSession(run.chatSessionId)
  if (sessionTabClosedCheck(records)(live)) {
    runOwnSends.delete(live)
    return false
  }
  return true
}

/** Plain automation run chats, closed as their tab's close button closes them. */
export function automationRunChats(
  runtime: OrcaRuntimeService,
  findAutomation: (automationId: string) => Automation | undefined
): RunChatSessions {
  return {
    owns: (run): run is RunChat => automationOwnsRunChat(run, findAutomation(run.automationId)),
    observe: observeRunChat,
    viewedNow: runChatViewedNow,
    open: runChatOpen,
    close: async (run, _reason, observed) => {
      const host = getStructuredAgentSessionHost()
      if (!host) {
        return false
      }
      const live = liveSession(run.chatSessionId)
      // A tab replaced meanwhile is not this run's to close: its session stays tracked. A message,
      // a viewer or new work before the tab goes keeps both; after it went, the agent runs on.
      let kept = false
      const committed = await closeChatTab(runtime, live, () => host, {
        onlyIfClosed: true,
        keepAgent: () => {
          const current = observeRunChat(run)
          kept =
            current.typedByUser ||
            current.phase !== observed.phase ||
            current.since !== observed.since ||
            runChatViewedNow(run)
          return kept
        }
      })
      if (committed && !kept) {
        runOwnSends.delete(live)
      }
      return committed && !kept
    },
    closedReason: () => undefined
  }
}
