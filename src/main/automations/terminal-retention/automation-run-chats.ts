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
import { automationRunRecency } from '../../../shared/automations/history/automation-session-reuse'
import { reusableChatRecord } from '../launch/automation-chat-session-reuse'
import { resolveAutomationChatRunMessageId } from '../observation/runtime-chat-run-observer'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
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

/** The chat a reusing automation's next run sends to, picked as reuse picks it. */
function reusedChatId(runs: readonly AutomationRun[], automation: Automation): string | undefined {
  const store = getStructuredAgentSessionHost()?.deps.store
  return runs
    .filter(isChatRun)
    .toSorted((a, b) => automationRunRecency(b) - automationRunRecency(a))
    .find((run) => !store || reusableChatRecord(store, run.chatSessionId, automation) !== 'skip')
    ?.chatSessionId
}

/** A run that opened a new chat: not a bot's, not the chat its automation reuses, not a turn
 *  in someone else's chat. */
export function automationOwnsRunChat(
  run: AutomationRun,
  automation: Automation | undefined,
  automationRuns: () => readonly AutomationRun[] = () => []
): run is RunChat {
  return (
    isChatRun(run) &&
    run.session?.phase !== 'closed' &&
    run.handledInTurn !== true &&
    automation !== undefined &&
    !automation.bot &&
    !(automation.reuseSession && reusedChatId(automationRuns(), automation) === run.chatSessionId)
  )
}

function liveSession(sessionId: string): string {
  const records = readAgentSessionRecordStore()
  return (records && lineageLiveSession(records, sessionId)?.sessionId) ?? sessionId
}

// Messages this process saw the chat take before the sweep first looked: at most the run's own
// accepted prompt, and only when this process sent it (admitted sends are counted in memory), so a message a
// person sent before that look still counts as theirs. The sweep saves `interactive` on its next
// tick (each minute), so only a restart inside that minute can miss a message.
// An entry goes once the chat closes, by the sweep or by hand.
const runOwnSends = new Map<string, number>()
// The latest turn each idle chat showed; a later turn without an end time is idle from first seen.
const idleTurns = new Map<string, { itemId: string; at: number | null }>()
const processStartedAt = Date.now() - process.uptime() * 1000
// A kept chat stays open without a tab until its background write lands; null: it failed, retry.
const backgroundKeeps = new Map<string, Promise<void> | null>()

function typedSinceFirstSight(run: RunChat, sessionId: string): boolean {
  const store = getStructuredAgentSessionHost()?.deps.store
  const count = store?.admittedSendCount(sessionId) ?? 0
  let own = runOwnSends.get(sessionId)
  if (own === undefined) {
    // Only a prompt its launch receipt shows accepted is the run's; an unconfirmed one never was.
    // The receipt is for the run's own session: every send to a successor (after /clear) is a person's.
    own =
      sessionId === run.chatSessionId &&
      (run.startedAt ?? run.createdAt) >= processStartedAt &&
      resolveAutomationChatRunMessageId(store, run, false) !== null
        ? Math.min(count, 1)
        : 0
    runOwnSends.set(sessionId, own)
  }
  return count > own
}

// Every idle turn is noted, so only the turn idle at this process's first look keeps the saved
// start, as a restart must; a later one without an end time is idle from first seen.
function idleSince(
  sessionId: string,
  itemId: string,
  completedAt: number | undefined
): number | null {
  const seen = idleTurns.get(sessionId)
  if (seen?.itemId === itemId) {
    return completedAt ?? seen.at
  }
  const at = seen ? Date.now() : null
  idleTurns.set(sessionId, { itemId, at })
  return completedAt ?? at
}

function forgetRunChat(sessionId: string): void {
  runOwnSends.delete(sessionId)
  idleTurns.delete(sessionId)
  backgroundKeeps.delete(sessionId)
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
        idleSince(live, latest.itemId, latest.turn.completedAt)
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
  const host = getStructuredAgentSessionHost()
  if (!host || !records) {
    return true
  }
  const live = liveSession(run.chatSessionId)
  if (backgroundKeeps.has(live)) {
    if (backgroundKeeps.get(live) === null) {
      void keepInBackground(host, live)
    }
    return true
  }
  if (sessionTabClosedCheck(records)(live)) {
    forgetRunChat(live)
    return false
  }
  return true
}

function tabGone(sessionId: string): boolean {
  const records = readAgentSessionRecordStore()
  return records !== null && sessionTabClosedCheck(records)(sessionId)
}

/** A person reached the chat after its tab went, so its agent runs on: it stays open without a tab. */
async function keepInBackground(host: StructuredAgentSessionHost, sessionId: string) {
  if (!tabGone(sessionId)) {
    backgroundKeeps.delete(sessionId)
    return
  }
  const reopened = new Error('Chat tab reopened')
  const write = host.tabs
    .setSessionTabVisibility(sessionId, false, undefined, {
      background: true,
      check: () => {
        if (!tabGone(sessionId)) {
          throw reopened
        }
      }
    })
    .then(
      () => void backgroundKeeps.delete(sessionId),
      (error: unknown) => {
        if (error === reopened) {
          backgroundKeeps.delete(sessionId)
          return
        }
        // The next sweep retries it.
        backgroundKeeps.set(sessionId, null)
        console.warn('[automations] could not keep a run chat open in the background:', error)
      }
    )
  backgroundKeeps.set(sessionId, write)
  await write
}

/** Plain automation run chats, closed as their tab's close button closes them. */
export function automationRunChats(
  runtime: OrcaRuntimeService,
  findAutomation: (automationId: string) => Automation | undefined,
  listRuns: (automationId: string) => readonly AutomationRun[] = () => []
): RunChatSessions {
  return {
    owns: (run): run is RunChat =>
      automationOwnsRunChat(run, findAutomation(run.automationId), () =>
        listRuns(run.automationId)
      ),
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
      if (committed && kept) {
        await keepInBackground(host, live)
      }
      if (committed && !kept) {
        forgetRunChat(live)
      }
      return committed && !kept
    },
    closedReason: () => undefined
  }
}
