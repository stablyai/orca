import type { Automation } from '#shared/automations/automation-definition'
import {
  isFinalAutomationRunStatus,
  type ReadonlyAutomationRun
} from '#shared/automations/history/automation-run'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { AddedReplyField } from '#shared/rpc-contract/added-reply-field'
import type { WorkerStartReceipt } from '#shared/orchestration/workers/orchestration-worker-start-result'
import type { RuntimeBotsPart } from '../../../../../agent-session/runtime-bots-part'
import type { RuntimeAutomationCommands } from '../../../../../integrations/automations/runtime-automation-commands'
import { canonicalOrcaSessionId } from '../../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { isEquivalentPaneKey } from '../../../../../orchestration/db/pane-key-match'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { RuntimeOrchestrationPart } from '../../../../../orchestration/runtime-orchestration-part'
import { botOfSession } from '../../../../../../bots/chats/bot-session-tabs'

export type AutomationKeepWorkersOpenLookup = {
  /** Whether the given automation currently has `keepWorkersOpen` enabled. */
  keepWorkersOpenForAutomation: (automationId: string) => boolean
  /** Automation id that owns or is actively running in this creator chat or terminal pane. */
  automationIdForCreator: (creator: {
    orcaSessionId: string | null
    paneKey: string | null
    isBotChat: boolean
  }) => string | null
}

type WorkerKeepOpenDefaultOptions = {
  /** Caller override (`--keep-open` / `--no-keep-open`). */
  keepOpen?: boolean
  automationKeepWorkersOpen?: AutomationKeepWorkersOpenLookup
}

type CoordinatorKeepOpenCaller = {
  orcaSessionId: string | null
  paneKey?: string | null
  creatorDispatchId: string | null
  retryOfDispatchId?: string | null
  followUpOfDispatchId?: string | null
}

type KeepOpenLookupRuntime = {
  parts: {
    bots: Pick<RuntimeBotsPart, 'records'>
    commands?: {
      automations?: Pick<RuntimeAutomationCommands, 'list' | 'listRuns'>
    }
  }
}

const MAX_CREATOR_WALK = 100

function canonicalSession(sessionId: string): string {
  return isOrcaSessionId(sessionId) ? canonicalOrcaSessionId(sessionId) : sessionId
}

function sameSessionId(left: string, right: string): boolean {
  return left === right || canonicalSession(left) === canonicalSession(right)
}

function runOrderAt(
  run: Pick<ReadonlyAutomationRun, 'dispatchedAt' | 'startedAt' | 'createdAt'>
): number {
  return run.dispatchedAt ?? run.startedAt ?? run.createdAt
}

function newestRun(runs: readonly ReadonlyAutomationRun[]): ReadonlyAutomationRun | undefined {
  let latest: ReadonlyAutomationRun | undefined
  let latestAt = -Infinity
  for (const run of runs) {
    const at = runOrderAt(run)
    if (!latest || at > latestAt) {
      latest = run
      latestAt = at
    }
  }
  return latest
}

function safeListAutomations(
  automations?: Pick<RuntimeAutomationCommands, 'list'>
): readonly Automation[] {
  try {
    return automations?.list() ?? []
  } catch {
    return []
  }
}

function safeListAutomationRuns(
  automations?: Pick<RuntimeAutomationCommands, 'listRuns'>
): readonly ReadonlyAutomationRun[] {
  try {
    return automations?.listRuns() ?? []
  } catch {
    return []
  }
}

function hasRecordedAutomationKeepWorkersOpen(db: OrchestrationDb, dispatchId: string): boolean {
  const startOptions = db.workerDispatches.getWorkerDispatch(dispatchId)?.start_options
  if (!startOptions) {
    return false
  }
  try {
    const parsed: unknown = JSON.parse(startOptions)
    return (
      typeof parsed === 'object' &&
      parsed !== null &&
      'automationKeepWorkersOpen' in parsed &&
      parsed.automationKeepWorkersOpen === true
    )
  } catch {
    return false
  }
}

/** In-memory lookup connecting creator sessions/panes to automations with `keepWorkersOpen`. */
export function createAutomationKeepWorkersOpenLookup(
  automations: Pick<RuntimeAutomationCommands, 'list' | 'listRuns'> | undefined,
  db: OrchestrationDb
): AutomationKeepWorkersOpenLookup {
  const listed = safeListAutomations(automations)
  const keepOpenById = new Map<string, boolean>()
  let hasAnyKeepOpen = false
  for (const automation of listed) {
    const enabled = automation.keepWorkersOpen === true
    keepOpenById.set(automation.id, enabled)
    if (enabled) {
      hasAnyKeepOpen = true
    }
  }
  if (!hasAnyKeepOpen) {
    return {
      keepWorkersOpenForAutomation: () => false,
      automationIdForCreator: () => null
    }
  }
  let cachedRuns: readonly ReadonlyAutomationRun[] | undefined
  const getRuns = (): readonly ReadonlyAutomationRun[] => {
    cachedRuns ??= safeListAutomationRuns(automations)
    return cachedRuns
  }
  return {
    keepWorkersOpenForAutomation: (automationId) => keepOpenById.get(automationId) === true,
    automationIdForCreator: ({ orcaSessionId, paneKey, isBotChat }) => {
      if (orcaSessionId) {
        const root = canonicalSession(orcaSessionId)
        const recorded =
          db.botConversationActsFor.getBotConversationActsFor(root)?.automationId ??
          (root !== orcaSessionId
            ? db.botConversationActsFor.getBotConversationActsFor(orcaSessionId)?.automationId
            : undefined)
        if (recorded) {
          return recorded
        }
        const chatRuns = getRuns().filter(
          (run) => run.chatSessionId !== null && sameSessionId(run.chatSessionId, orcaSessionId)
        )
        if (chatRuns.length > 0) {
          const active = newestRun(
            chatRuns.filter((run) => !isFinalAutomationRunStatus(run.status))
          )
          if (active) {
            return active.automationId
          }
          // Shared bot chats (e.g. Home Chat) only inherit while an automation run is active.
          if (!isBotChat) {
            const latest = newestRun(chatRuns)
            if (latest) {
              return latest.automationId
            }
          }
        }
      }
      if (paneKey) {
        const paneRuns = getRuns().filter((run) =>
          run.terminalPaneKey ? isEquivalentPaneKey(run.terminalPaneKey, paneKey) : false
        )
        if (paneRuns.length > 0) {
          const active = newestRun(
            paneRuns.filter((run) => !isFinalAutomationRunStatus(run.status))
          )
          const matched = active ?? newestRun(paneRuns)
          if (matched) {
            return matched.automationId
          }
        }
      }
      return null
    }
  }
}

/** Whether `dispatchId` (or any creator/retried/followed-up ancestor) belongs to an automation with `keepWorkersOpen`. */
function startedByKeepWorkersOpenAutomation(
  db: OrchestrationDb,
  dispatchId: string,
  isBotChat: (sessionId: string) => boolean,
  lookup: AutomationKeepWorkersOpenLookup | undefined
): boolean {
  if (!lookup) {
    return false
  }
  const seen = new Set<string>()
  const queue: string[] = [dispatchId]
  while (queue.length > 0 && seen.size < MAX_CREATOR_WALK) {
    const id = queue.shift()
    if (!id || seen.has(id)) {
      continue
    }
    seen.add(id)
    if (hasRecordedAutomationKeepWorkersOpen(db, id)) {
      return true
    }
    const context = db.dispatches.getDispatchContextById(id)
    if (!context) {
      continue
    }
    const run = context.creator_dispatch_id ? undefined : db.runs.getRun(context.run_id)
    const orcaSessionId =
      context.creator_orca_session_id ?? run?.coordinator_orca_session_id ?? null
    const paneKey = context.creator_pane_key ?? run?.coordinator_pane_key ?? null
    if (orcaSessionId || paneKey) {
      const automationId = lookup.automationIdForCreator({
        orcaSessionId,
        paneKey,
        isBotChat: Boolean(orcaSessionId && isBotChat(orcaSessionId))
      })
      if (automationId && lookup.keepWorkersOpenForAutomation(automationId)) {
        return true
      }
    }
    for (const related of [
      context.creator_dispatch_id,
      context.retry_of_dispatch_id,
      context.follow_up_of_dispatch_id
    ]) {
      if (related && !seen.has(related)) {
        queue.push(related)
      }
    }
  }
  return false
}

/** Pre-dispatch check for whether a worker started by `caller` inherits `keepWorkersOpen` from an automation. */
export function callerStartedByKeepWorkersOpenAutomation(
  db: OrchestrationDb,
  caller: CoordinatorKeepOpenCaller,
  isBotChat: (sessionId: string) => boolean,
  lookup: AutomationKeepWorkersOpenLookup | undefined
): boolean {
  if (!lookup) {
    return false
  }
  const orcaSessionId = caller.orcaSessionId
  const paneKey = caller.paneKey ?? null
  if (orcaSessionId || paneKey) {
    const automationId = lookup.automationIdForCreator({
      orcaSessionId,
      paneKey,
      isBotChat: Boolean(orcaSessionId && isBotChat(orcaSessionId))
    })
    if (automationId && lookup.keepWorkersOpenForAutomation(automationId)) {
      return true
    }
  }
  for (const related of [
    caller.creatorDispatchId,
    caller.retryOfDispatchId,
    caller.followUpOfDispatchId
  ]) {
    if (related && startedByKeepWorkersOpenAutomation(db, related, isBotChat, lookup)) {
      return true
    }
  }
  return false
}

/** Resolves whether a start caller belongs to an automation with `keepWorkersOpen: true`. */
function resolveAutomationKeepWorkersOpenForCaller(
  runtime: KeepOpenLookupRuntime,
  db: OrchestrationDb,
  caller: CoordinatorKeepOpenCaller
): boolean {
  const isBotChat = (sessionId: string) =>
    botOfSession(runtime.parts.bots.records, sessionId) !== null
  const lookup = createAutomationKeepWorkersOpenLookup(runtime.parts.commands?.automations, db)
  return callerStartedByKeepWorkersOpenAutomation(db, caller, isBotChat, lookup)
}

/** Resolves both automation provenance and effective keep-open flag for a local worker start. */
export function resolveLocalWorkerKeepOpen(args: {
  runtime: KeepOpenLookupRuntime
  db: OrchestrationDb
  coordinator: { orcaSessionId?: string | null; paneKey?: string | null } | null
  helperCreatorId?: string
  retryOf?: string
  followUpOf?: string
  keepOpen?: boolean
}): { automationKeepWorkersOpen: boolean; keepWorkerOpen: boolean } {
  const automationKeepWorkersOpen = resolveAutomationKeepWorkersOpenForCaller(
    args.runtime,
    args.db,
    {
      orcaSessionId: args.coordinator?.orcaSessionId ?? null,
      paneKey: args.coordinator?.paneKey ?? null,
      creatorDispatchId: args.helperCreatorId ?? null,
      retryOfDispatchId: args.retryOf ?? null,
      followUpOfDispatchId: args.followUpOf ?? null
    }
  )
  return {
    automationKeepWorkersOpen,
    keepWorkerOpen: args.keepOpen === true || (args.keepOpen !== false && automationKeepWorkersOpen)
  }
}

/** Whether a started worker stays open after it reports when the caller asked nothing. A worker in its
 *  own new workspace is that workspace's chat, so it stays; one a bot's chat started (itself, or through
 *  a worker of its own) closes, unless its automation keeps workers open. */
export function workerKeepOpenByDefault(
  db: OrchestrationDb,
  worktree: string | undefined,
  dispatchId: string,
  isBotChat: (sessionId: string) => boolean,
  options?: WorkerKeepOpenDefaultOptions
): boolean {
  if (options?.keepOpen === false) {
    return false
  }
  if (options?.keepOpen === true) {
    return true
  }
  if (
    startedByKeepWorkersOpenAutomation(
      db,
      dispatchId,
      isBotChat,
      options?.automationKeepWorkersOpen
    )
  ) {
    return true
  }
  if (worktree !== 'new-child' && worktree !== 'new-top-level') {
    return false
  }
  return !startedForBot(db, dispatchId, isBotChat)
}

/** The same default for a worker whose Dispatch lives on the server that runs it, decided here from
 *  the same records a local start uses: the calling chat, and the Dispatch of the worker that is
 *  calling (terminal or chat), since that server does not know this host's bots or automations. */
export function coordinatorKeepOpenByDefault(
  db: OrchestrationDb,
  worktree: string | undefined,
  caller: CoordinatorKeepOpenCaller,
  isBotChat: (sessionId: string) => boolean,
  options?: WorkerKeepOpenDefaultOptions
): boolean {
  if (options?.keepOpen === false) {
    return false
  }
  if (options?.keepOpen === true) {
    return true
  }
  if (
    callerStartedByKeepWorkersOpenAutomation(
      db,
      caller,
      isBotChat,
      options?.automationKeepWorkersOpen
    )
  ) {
    return true
  }
  if (worktree !== 'new-child' && worktree !== 'new-top-level') {
    return false
  }
  if (caller.orcaSessionId && isBotChat(caller.orcaSessionId)) {
    return false
  }
  return !(caller.creatorDispatchId && startedForBot(db, caller.creatorDispatchId, isBotChat))
}

// Walks the recorded creators up to the root coordinator, whose session is the Run's when unrecorded.
export function startedForBot(
  db: OrchestrationDb,
  dispatchId: string,
  isBotChat: (sessionId: string) => boolean
): boolean {
  const seen = new Set<string>()
  let id: string | null = dispatchId
  while (id && !seen.has(id) && seen.size < MAX_CREATOR_WALK) {
    seen.add(id)
    const context = db.dispatches.getDispatchContextById(id)
    if (!context) {
      return false
    }
    const session =
      context.creator_orca_session_id ??
      (context.creator_dispatch_id
        ? null
        : db.runs.getRun(context.run_id)?.coordinator_orca_session_id)
    if (session && isBotChat(session)) {
      return true
    }
    id = context.creator_dispatch_id
  }
  return false
}

/** Tells the CLI whether to keep the worker open when it asked nothing; older CLIs ignore it. */
export function withKeepOpenDefault<T>(
  runtime: KeepOpenLookupRuntime & {
    parts: {
      orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDb'>
    }
  },
  worktree: string | undefined,
  receipt: T,
  options?: Pick<WorkerKeepOpenDefaultOptions, 'keepOpen'>
): T {
  if (!receipt || typeof receipt !== 'object' || !('dispatchId' in receipt)) {
    return receipt
  }
  const { dispatchId } = receipt
  if (typeof dispatchId !== 'string') {
    return receipt
  }
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const keepOpenByDefault = workerKeepOpenByDefault(
    db,
    worktree,
    dispatchId,
    (sessionId) => botOfSession(runtime.parts.bots.records, sessionId) !== null,
    {
      keepOpen: options?.keepOpen,
      automationKeepWorkersOpen: createAutomationKeepWorkersOpenLookup(
        runtime.parts.commands?.automations,
        db
      )
    }
  )
  return { ...receipt, keepOpenByDefault } satisfies AddedReplyField<
    WorkerStartReceipt,
    'keepOpenByDefault'
  >
}
