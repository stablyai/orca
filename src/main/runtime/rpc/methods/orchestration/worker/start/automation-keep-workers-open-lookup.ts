import type { Automation } from '#shared/automations/automation-definition'
import { readAutomationRunMessage } from '#shared/automations/automation-run-message'
import {
  isFinalAutomationRunStatus,
  type ReadonlyAutomationRun
} from '#shared/automations/history/automation-run'
import { isOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { RuntimeAutomationCommands } from '../../../../../integrations/automations/runtime-automation-commands'
import { canonicalOrcaSessionId } from '../../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { isEquivalentPaneKey } from '../../../../../orchestration/db/pane-key-match'
import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'

export type AutomationKeepWorkersOpenLookup = {
  /** Whether the given automation currently has `keepWorkersOpen` enabled. */
  keepWorkersOpenForAutomation: (automationId: string) => boolean
  /** Automation ids owning or actively executing in this creator chat or terminal pane. */
  automationIdsForCreator: (creator: {
    orcaSessionId: string | null
    paneKey: string | null
    isBotChat: boolean
  }) => readonly string[]
  /** Whether the creator chat or pane belongs to or is actively executing a `keepWorkersOpen` automation, including deleted one-shot definitions while their turn runs. */
  keepWorkersOpenForCreator?: (creator: {
    orcaSessionId: string | null
    paneKey: string | null
    isBotChat: boolean
  }) => boolean
}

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

function oldestRun(runs: readonly ReadonlyAutomationRun[]): ReadonlyAutomationRun | undefined {
  let earliest: ReadonlyAutomationRun | undefined
  let earliestAt = Infinity
  for (const run of runs) {
    const at = runOrderAt(run)
    if (!earliest || at < earliestAt) {
      earliest = run
      earliestAt = at
    }
  }
  return earliest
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

type ExecutingTurnAutomationProvenance = {
  automationIds: string[]
  keepWorkersOpenIds: Set<string>
}

function collectMessageAutomationProvenance(
  body: AgentJournalRenderItem['body'] | undefined,
  automationIds: Set<string>,
  keepWorkersOpenIds: Set<string>
): void {
  if (body?.kind !== 'message') {
    return
  }
  if (body.origin === 'automation-run') {
    const run = readAutomationRunMessage(body.automationRun)
    if (run?.automation.id) {
      automationIds.add(run.automation.id)
      if (run.keepWorkersOpen === true) {
        keepWorkersOpenIds.add(run.automation.id)
      }
    }
  }
  if (body.turnAutomationIds) {
    for (const id of body.turnAutomationIds) {
      if (id) {
        automationIds.add(id)
      }
    }
  }
  if (body.turnAutomationKeepWorkersOpenIds) {
    for (const id of body.turnAutomationKeepWorkersOpenIds) {
      if (id) {
        automationIds.add(id)
        keepWorkersOpenIds.add(id)
      }
    }
  }
}

/** Reads executing-turn automation provenance from the live structured chat host; null when no host work is published for this session. */
function executingChatTurnAutomationProvenance(
  sessionId: string,
  root: string
): ExecutingTurnAutomationProvenance | null {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return null
  }
  const work =
    host.publishedWork(sessionId) ?? (root !== sessionId ? host.publishedWork(root) : undefined)
  if (!work) {
    return null
  }
  const automationIds = new Set<string>()
  const keepWorkersOpenIds = new Set<string>()
  if (!work.working && !work.activeTurn && !work.activeTurnOpener) {
    return { automationIds: [], keepWorkersOpenIds }
  }
  for (const id of work.activeTurnAutomationIds ?? []) {
    if (id) {
      automationIds.add(id)
    }
  }
  for (const id of work.activeTurnAutomationKeepWorkersOpenIds ?? []) {
    if (id) {
      automationIds.add(id)
      keepWorkersOpenIds.add(id)
    }
  }
  collectMessageAutomationProvenance(work.activeTurnOpener?.body, automationIds, keepWorkersOpenIds)
  return { automationIds: [...automationIds], keepWorkersOpenIds }
}

function executingTurnHasKeepWorkersOpen(
  executing: ExecutingTurnAutomationProvenance,
  keepOpenById: ReadonlyMap<string, boolean>
): boolean {
  return executing.automationIds.some((id) =>
    keepOpenById.has(id) ? keepOpenById.get(id) === true : executing.keepWorkersOpenIds.has(id)
  )
}

function sessionCreatorAutomationIds(
  db: OrchestrationDb,
  getRuns: () => readonly ReadonlyAutomationRun[],
  orcaSessionId: string,
  isBotChat: boolean
): string[] {
  const root = canonicalSession(orcaSessionId)
  const recorded =
    db.botConversationActsFor.getBotConversationActsFor(root)?.automationId ??
    (root !== orcaSessionId
      ? db.botConversationActsFor.getBotConversationActsFor(orcaSessionId)?.automationId
      : undefined)
  const executing = executingChatTurnAutomationProvenance(orcaSessionId, root)
  if (executing !== null) {
    const combined = recorded
      ? [recorded, ...executing.automationIds]
      : [...executing.automationIds]
    // Shared bot chats resolve strictly from the currently executing turn, never from queued or completed runs.
    if (isBotChat || combined.length > 0) {
      return combined
    }
  }
  if (recorded) {
    return [recorded]
  }
  const chatRuns = getRuns().filter(
    (run) => run.chatSessionId !== null && sameSessionId(run.chatSessionId, orcaSessionId)
  )
  if (chatRuns.length === 0) {
    return []
  }
  const activeRuns = chatRuns.filter((run) => !isFinalAutomationRunStatus(run.status))
  if (activeRuns.length > 0) {
    // Without live host turn state, shared bot chats run FIFO so the earliest non-final run is executing.
    const active = isBotChat ? oldestRun(activeRuns) : newestRun(activeRuns)
    return active ? [active.automationId] : []
  }
  if (!isBotChat) {
    const latest = newestRun(chatRuns)
    return latest ? [latest.automationId] : []
  }
  return []
}

function sessionCreatorHasKeepWorkersOpen(
  db: OrchestrationDb,
  keepOpenById: ReadonlyMap<string, boolean>,
  hasAnyKeepOpen: boolean,
  getRuns: () => readonly ReadonlyAutomationRun[],
  orcaSessionId: string,
  isBotChat: boolean
): boolean {
  const root = canonicalSession(orcaSessionId)
  const recorded =
    db.botConversationActsFor.getBotConversationActsFor(root)?.automationId ??
    (root !== orcaSessionId
      ? db.botConversationActsFor.getBotConversationActsFor(orcaSessionId)?.automationId
      : undefined)
  if (recorded && keepOpenById.get(recorded) === true) {
    return true
  }
  const executing = executingChatTurnAutomationProvenance(orcaSessionId, root)
  if (executing !== null) {
    if (executingTurnHasKeepWorkersOpen(executing, keepOpenById)) {
      return true
    }
    if (isBotChat || recorded || executing.automationIds.length > 0) {
      return false
    }
  }
  if (recorded || !hasAnyKeepOpen) {
    return false
  }
  const chatRuns = getRuns().filter(
    (run) => run.chatSessionId !== null && sameSessionId(run.chatSessionId, orcaSessionId)
  )
  if (chatRuns.length === 0) {
    return false
  }
  const activeRuns = chatRuns.filter((run) => !isFinalAutomationRunStatus(run.status))
  if (activeRuns.length > 0) {
    const active = isBotChat ? oldestRun(activeRuns) : newestRun(activeRuns)
    return active ? keepOpenById.get(active.automationId) === true : false
  }
  if (!isBotChat) {
    const latest = newestRun(chatRuns)
    return latest ? keepOpenById.get(latest.automationId) === true : false
  }
  return false
}

function paneCreatorAutomationIds(
  getRuns: () => readonly ReadonlyAutomationRun[],
  paneKey: string
): string[] {
  const paneRuns = getRuns().filter((run) =>
    run.terminalPaneKey ? isEquivalentPaneKey(run.terminalPaneKey, paneKey) : false
  )
  if (paneRuns.length === 0) {
    return []
  }
  const active = newestRun(paneRuns.filter((run) => !isFinalAutomationRunStatus(run.status)))
  const matched = active ?? newestRun(paneRuns)
  return matched ? [matched.automationId] : []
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
  let cachedRuns: readonly ReadonlyAutomationRun[] | undefined
  const getRuns = (): readonly ReadonlyAutomationRun[] => {
    cachedRuns ??= safeListAutomationRuns(automations)
    return cachedRuns
  }
  return {
    keepWorkersOpenForAutomation: (automationId) => keepOpenById.get(automationId) === true,
    automationIdsForCreator: ({ orcaSessionId, paneKey, isBotChat }) => {
      if (orcaSessionId) {
        const ids = sessionCreatorAutomationIds(db, getRuns, orcaSessionId, isBotChat)
        if (ids.length > 0 || isBotChat) {
          return ids
        }
      }
      return paneKey && hasAnyKeepOpen ? paneCreatorAutomationIds(getRuns, paneKey) : []
    },
    keepWorkersOpenForCreator: ({ orcaSessionId, paneKey, isBotChat }) => {
      if (orcaSessionId) {
        if (
          sessionCreatorHasKeepWorkersOpen(
            db,
            keepOpenById,
            hasAnyKeepOpen,
            getRuns,
            orcaSessionId,
            isBotChat
          )
        ) {
          return true
        }
        if (isBotChat) {
          return false
        }
      }
      if (!paneKey || !hasAnyKeepOpen) {
        return false
      }
      return paneCreatorAutomationIds(getRuns, paneKey).some(
        (automationId) => keepOpenById.get(automationId) === true
      )
    }
  }
}

export function creatorHasKeepWorkersOpenAutomation(
  lookup: AutomationKeepWorkersOpenLookup | undefined,
  creator: { orcaSessionId: string | null; paneKey: string | null; isBotChat: boolean }
): boolean {
  if (!lookup || (!creator.orcaSessionId && !creator.paneKey)) {
    return false
  }
  if (lookup.keepWorkersOpenForCreator) {
    return lookup.keepWorkersOpenForCreator(creator)
  }
  return lookup
    .automationIdsForCreator(creator)
    .some((automationId) => lookup.keepWorkersOpenForAutomation(automationId))
}
