import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { isBotGroupMemberSession } from '../../../shared/bots/bot-group'
import { botHomes } from '../../../shared/bots/bot-home-of'
import type { BotRunReconcile } from '../../automations/bot-automation-launch'
import type { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readSavedUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { isBotSessionThreadLinked } from '../chats/bot-chat-replacement'
import { botHomeRootOf } from '../workspaces/bot-home-chat-name'
import { closeSupersededLooks } from '../look-around/bot-superseded-look-close'

type AutomationHost = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>
type SavedAutomationRun = Pick<
  AutomationRun,
  'chatSessionId' | 'event' | 'trigger' | 'status' | 'scheduledFor' | 'notStarted'
>

const MAX_TRACKED_AUTOMATIONS = 512
const MAX_TRACKED_FAILED_RUNS_PER_AUTOMATION = 32
const limitedBackgroundRunsByRuntime = new WeakMap<
  OrcaRuntimeService,
  Map<string, Map<string, number>>
>()
const hydratedAutomationsByRuntime = new WeakMap<OrcaRuntimeService, Set<string>>()

function getTrackedLimitedRuns(runtime: OrcaRuntimeService): Map<string, Map<string, number>> {
  let byAutomation = limitedBackgroundRunsByRuntime.get(runtime)
  if (!byAutomation) {
    byAutomation = new Map()
    limitedBackgroundRunsByRuntime.set(runtime, byAutomation)
  }
  return byAutomation
}

function getHydratedAutomations(runtime: OrcaRuntimeService): Set<string> {
  let hydrated = hydratedAutomationsByRuntime.get(runtime)
  if (!hydrated) {
    hydrated = new Set()
    hydratedAutomationsByRuntime.set(runtime, hydrated)
  }
  return hydrated
}

function markHydrated(runtime: OrcaRuntimeService, automationId: string): void {
  const hydrated = getHydratedAutomations(runtime)
  if (hydrated.has(automationId)) {
    return
  }
  if (hydrated.size >= MAX_TRACKED_AUTOMATIONS) {
    const oldest = hydrated.values().next().value
    if (oldest !== undefined) {
      hydrated.delete(oldest)
    }
  }
  hydrated.add(automationId)
}

function trackLimitedRun(
  runtime: OrcaRuntimeService,
  automationId: string,
  sessionId: string,
  scheduledFor: number
): void {
  const byAutomation = getTrackedLimitedRuns(runtime)
  let tracked = byAutomation.get(automationId)
  if (!tracked) {
    if (byAutomation.size >= MAX_TRACKED_AUTOMATIONS) {
      const oldest = byAutomation.keys().next().value
      if (oldest !== undefined) {
        byAutomation.delete(oldest)
        hydratedAutomationsByRuntime.get(runtime)?.delete(oldest)
      }
    }
    tracked = new Map()
    byAutomation.set(automationId, tracked)
  }
  if (tracked.size >= MAX_TRACKED_FAILED_RUNS_PER_AUTOMATION && !tracked.has(sessionId)) {
    const oldestSession = tracked.keys().next().value
    if (oldestSession !== undefined) {
      tracked.delete(oldestSession)
    }
  }
  const existing = tracked.get(sessionId)
  tracked.set(sessionId, existing === undefined ? scheduledFor : Math.max(existing, scheduledFor))
}

function savedAutomationRuns(
  runtime: OrcaRuntimeService,
  automationId: string
): readonly SavedAutomationRun[] | null {
  try {
    return runtime.listAutomationRuns?.(automationId) ?? null
  } catch {
    return null
  }
}

function savedFailedRunSessions(runs: readonly SavedAutomationRun[]): Map<string, number> {
  const seenSessions = new Set<string>()
  const protectedSessions = new Set<string>()
  const failedBySession = new Map<string, number>()
  for (const run of runs) {
    const sessionId = run.chatSessionId
    if (!sessionId) {
      continue
    }
    if (seenSessions.has(sessionId)) {
      protectedSessions.add(sessionId)
    } else {
      seenSessions.add(sessionId)
    }
    if (run.event || run.trigger === 'event' || run.status !== 'dispatch_failed') {
      protectedSessions.add(sessionId)
      continue
    }
    if (run.notStarted) {
      continue
    }
    failedBySession.set(sessionId, run.scheduledFor)
  }
  for (const sessionId of protectedSessions) {
    failedBySession.delete(sessionId)
  }
  return failedBySession
}

async function hydrateLimitedBackgroundRuns(
  runtime: OrcaRuntimeService,
  host: AutomationHost,
  automationId: string
): Promise<void> {
  const hydrated = getHydratedAutomations(runtime)
  if (hydrated.has(automationId)) {
    return
  }
  const runs = savedAutomationRuns(runtime, automationId)
  if (!runs) {
    return
  }
  const candidates = [...savedFailedRunSessions(runs)].sort(([, a], [, b]) => a - b)
  const existing = limitedBackgroundRunsByRuntime.get(runtime)?.get(automationId)
  for (const [failedId, failedAt] of candidates) {
    if (existing?.has(failedId)) {
      continue
    }
    if (!host.deps.store.getConversation(failedId)) {
      continue
    }
    if (!host.deps.store.isSessionInBackground(failedId)) {
      continue
    }
    const cut = await readSavedUsageLimitCut(host.deps.journalDatabase, failedId).catch(() => null)
    if (cut) {
      trackLimitedRun(runtime, automationId, failedId, failedAt)
    }
  }
  markHydrated(runtime, automationId)
}

export async function reconcileLimitedBackgroundRuns(
  runtime: OrcaRuntimeService,
  host: AutomationHost,
  sessionId: string,
  { automationId, bot, scheduledFor, rerun, succeeded }: BotRunReconcile
): Promise<void> {
  if (!succeeded) {
    if (!host.deps.store.isSessionInBackground(sessionId)) {
      return
    }
    const cut = await host
      .journalReads(sessionId)
      .then((reads) => reads.usageLimitCut())
      .catch(() => null)
    if (!cut) {
      return
    }
    trackLimitedRun(runtime, automationId, sessionId, scheduledFor)
    return
  }
  await hydrateLimitedBackgroundRuns(runtime, host, automationId)
  const byAutomation = limitedBackgroundRunsByRuntime.get(runtime)
  const tracked = byAutomation?.get(automationId)
  if (!tracked || tracked.size === 0) {
    return
  }
  const rootOf = botHomeRootOf(host)
  const homeRoots = new Set(botHomes(bot).map((entry) => rootOf(entry.sessionId)))
  const eligible: string[] = []
  const stale: string[] = []
  for (const [failedId, failedAt] of tracked.entries()) {
    const superseded = rerun ? failedAt <= scheduledFor : failedAt < scheduledFor
    if (failedId === sessionId || !superseded) {
      continue
    }
    const root = rootOf(failedId)
    if (
      !host.deps.store.getConversation(failedId) ||
      !host.deps.store.isSessionInBackground(failedId) ||
      homeRoots.has(root) ||
      isBotGroupMemberSession(failedId) ||
      isBotGroupMemberSession(root) ||
      isBotSessionThreadLinked(runtime, failedId) ||
      (root !== failedId && isBotSessionThreadLinked(runtime, root))
    ) {
      stale.push(failedId)
      continue
    }
    eligible.push(failedId)
  }
  for (const failedId of stale) {
    tracked.delete(failedId)
  }
  if (eligible.length > 0) {
    await closeSupersededLooks(host, eligible)
    for (const failedId of eligible) {
      if (!host.deps.store.isSessionInBackground(failedId)) {
        tracked.delete(failedId)
      }
    }
  }
  if (tracked.size === 0 && byAutomation?.get(automationId) === tracked) {
    byAutomation.delete(automationId)
  }
}
