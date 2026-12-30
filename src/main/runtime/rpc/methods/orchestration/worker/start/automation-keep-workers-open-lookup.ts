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

function messageAutomationIds(body: AgentJournalRenderItem['body'] | undefined): string[] {
  if (body?.kind !== 'message') {
    return []
  }
  const ids: string[] = []
  if (body.origin === 'automation-run') {
    const automationId = readAutomationRunMessage(body.automationRun)?.automation.id
    if (automationId) {
      ids.push(automationId)
    }
  }
  if (body.turnAutomationIds) {
    for (const id of body.turnAutomationIds) {
      if (id) {
        ids.push(id)
      }
    }
  }
  return ids
}

/** Reads executing-turn automation provenance from the live structured chat host; null when no host work is published for this session. */
function executingChatTurnAutomationIds(sessionId: string, root: string): string[] | null {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    return null
  }
  const work =
    host.publishedWork(sessionId) ?? (root !== sessionId ? host.publishedWork(root) : undefined)
  if (!work) {
    return null
  }
  if (!work.working && !work.activeTurn && !work.activeTurnOpener) {
    return []
  }
  const ids = new Set<string>()
  for (const id of work.activeTurnAutomationIds ?? []) {
    if (id) {
      ids.add(id)
    }
  }
  for (const id of messageAutomationIds(work.activeTurnOpener?.body)) {
    ids.add(id)
  }
  return [...ids]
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
  const executing = executingChatTurnAutomationIds(orcaSessionId, root)
  if (executing !== null) {
    const combined = recorded ? [recorded, ...executing] : executing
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
  if (!hasAnyKeepOpen) {
    return {
      keepWorkersOpenForAutomation: () => false,
      automationIdsForCreator: () => []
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
      return paneKey ? paneCreatorAutomationIds(getRuns, paneKey) : []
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
  return lookup
    .automationIdsForCreator(creator)
    .some((automationId) => lookup.keepWorkersOpenForAutomation(automationId))
}
