import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import { botHomes } from '../../../shared/bots/chats/bot-home-of'
import type { BotRunReconcile } from '../../automations/bot-automation-launch'
import type { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readSavedUsageLimitCut } from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotConversationActsFor } from '../../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import { orchestrationDbClassLoading } from '../../runtime/orchestration/db/orchestration-db-class'
import { isBotSessionThreadLinked } from '../chats/bot-chat-replacement'
import { botHomeRootOf } from '../workspaces/bot-home-chat-name'
import { closeSupersededLooks } from '../look-around/bot-superseded-look-close'

type AutomationHost = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>
type SavedAutomationRun = Pick<
  AutomationRun,
  'automationId' | 'chatSessionId' | 'event' | 'trigger' | 'status' | 'scheduledFor' | 'notStarted'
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

function savedAutomationRuns(runtime: OrcaRuntimeService): readonly SavedAutomationRun[] | null {
  try {
    return runtime.listAutomationRuns?.() ?? null
  } catch {
    return null
  }
}

function savedFailedRunSessions(
  runs: readonly SavedAutomationRun[],
  automationId: string,
  rootOf: (sessionId: string) => string
): Map<string, number> {
  const seenRoots = new Set<string>()
  const protectedRoots = new Set<string>()
  const failedBySession = new Map<string, number>()
  for (const run of runs) {
    const sessionId = run.chatSessionId
    if (!sessionId) {
      continue
    }
    const root = rootOf(sessionId)
    if (seenRoots.has(root)) {
      protectedRoots.add(root)
    } else {
      seenRoots.add(root)
    }
    if (run.event || run.trigger === 'event' || run.status !== 'dispatch_failed') {
      protectedRoots.add(root)
      continue
    }
    if (run.automationId !== automationId || run.notStarted) {
      continue
    }
    failedBySession.set(sessionId, run.scheduledFor)
  }
  for (const sessionId of failedBySession.keys()) {
    if (protectedRoots.has(rootOf(sessionId))) {
      failedBySession.delete(sessionId)
    }
  }
  return failedBySession
}

async function readAutomationActsFor(
  runtime: OrcaRuntimeService,
  roots: readonly string[]
): Promise<Map<string, BotConversationActsFor> | null> {
  if (roots.length === 0) {
    return new Map()
  }
  try {
    const hasExisting = typeof runtime.getExistingOrchestrationDb === 'function'
    let db = hasExisting
      ? runtime.getExistingOrchestrationDb()
      : (runtime.getOrchestrationDb?.() ?? null)
    if (!db && hasExisting) {
      const loading = orchestrationDbClassLoading()
      if (loading) {
        await loading
        db = runtime.getExistingOrchestrationDb()
      }
    }
    if (!db?.botConversationActsFor) {
      return new Map()
    }
    return db.botConversationActsFor.listBotConversationActsFor(roots)
  } catch {
    return null
  }
}

async function readUsageLimitCutState(
  host: AutomationHost,
  sessionId: string
): Promise<'limited' | 'none' | 'error'> {
  try {
    const cut = await readSavedUsageLimitCut(host.deps.journalDatabase, sessionId)
    return cut ? 'limited' : 'none'
  } catch {
    return 'error'
  }
}

async function hydrateLimitedBackgroundRuns(
  runtime: OrcaRuntimeService,
  host: AutomationHost,
  automationId: string,
  rootOf: (sessionId: string) => string
): Promise<ReadonlySet<string>> {
  const freshlyLimited = new Set<string>()
  const hydrated = getHydratedAutomations(runtime)
  if (hydrated.has(automationId)) {
    return freshlyLimited
  }
  const runs = savedAutomationRuns(runtime)
  if (!runs) {
    return freshlyLimited
  }
  const existing = limitedBackgroundRunsByRuntime.get(runtime)?.get(automationId)
  const candidates = [...savedFailedRunSessions(runs, automationId, rootOf)]
    .sort(([, a], [, b]) => a - b)
    .filter(
      ([failedId]) =>
        !existing?.has(failedId) &&
        Boolean(host.deps.store.getConversation(failedId)) &&
        host.deps.store.isSessionInBackground(failedId)
    )
  const actsFor = await readAutomationActsFor(
    runtime,
    candidates.map(([failedId]) => rootOf(failedId))
  )
  if (!actsFor) {
    return freshlyLimited
  }
  let readFailed = false
  for (const [failedId, failedAt] of candidates) {
    if (actsFor.get(rootOf(failedId))?.automationId !== automationId) {
      continue
    }
    const state = await readUsageLimitCutState(host, failedId)
    if (state === 'error') {
      readFailed = true
      continue
    }
    if (state === 'limited') {
      trackLimitedRun(runtime, automationId, failedId, failedAt)
      freshlyLimited.add(failedId)
    }
  }
  if (!readFailed) {
    markHydrated(runtime, automationId)
  }
  return freshlyLimited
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
  const rootOf = botHomeRootOf(host)
  const freshlyLimited = await hydrateLimitedBackgroundRuns(runtime, host, automationId, rootOf)
  const byAutomation = limitedBackgroundRunsByRuntime.get(runtime)
  const tracked = byAutomation?.get(automationId)
  if (!tracked || tracked.size === 0) {
    return
  }
  const homeRoots = new Set(botHomes(bot).map((entry) => rootOf(entry.sessionId)))
  const eligible: string[] = []
  const stale: string[] = []
  const trackedEntries = Array.from(tracked.entries())
  for (const [failedId, failedAt] of trackedEntries) {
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
    if (!freshlyLimited.has(failedId)) {
      const state = await readUsageLimitCutState(host, failedId)
      if (state === 'none') {
        stale.push(failedId)
        continue
      }
      if (state === 'error') {
        continue
      }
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
