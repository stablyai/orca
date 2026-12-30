import type {
  AgentJournalMessageItem,
  AgentJournalRenderItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import { readAutomationRunMessage } from '#shared/automations/automation-run-message'
import { readJournalDomainTurnAttribution } from './journal-domain-turn-attribution'
import type { JournalSqlScope } from './journal-sql-scope'

export type TurnAutomationProvenance = {
  automationIds: string[]
  keepWorkersOpenIds: string[]
}

const MAX_CONTINUATION_HOPS = 16

function collectFromMessageBody(
  body: AgentJournalRenderItem['body'] | undefined,
  automationIds: Set<string>,
  keepWorkersOpenIds: Set<string>,
  cutTurnIds: string[]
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
  if (body.connectorClaim?.cutTurnId) {
    cutTurnIds.push(body.connectorClaim.cutTurnId)
  }
}

/** Collects executing-turn automation ids and snapshotted keep-open ids, following any connector continuation chain. */
export function collectTurnAutomationProvenance(
  scope: JournalSqlScope,
  messages: readonly AgentJournalRenderItem[],
  opener: AgentJournalRenderItem | null
): TurnAutomationProvenance {
  const automationIds = new Set<string>()
  const keepWorkersOpenIds = new Set<string>()
  const pendingCuts: string[] = []
  const visitedCuts = new Set<string>()

  const inspect = (
    turnMessages: readonly AgentJournalRenderItem[],
    turnOpener: AgentJournalRenderItem | null
  ) => {
    for (const message of turnMessages) {
      collectFromMessageBody(message.body, automationIds, keepWorkersOpenIds, pendingCuts)
    }
    if (turnOpener) {
      collectFromMessageBody(turnOpener.body, automationIds, keepWorkersOpenIds, pendingCuts)
    }
  }

  inspect(messages, opener)

  while (pendingCuts.length > 0 && visitedCuts.size < MAX_CONTINUATION_HOPS) {
    const cutTurnId = pendingCuts.shift()
    if (!cutTurnId || visitedCuts.has(cutTurnId)) {
      continue
    }
    visitedCuts.add(cutTurnId)
    const prior = readJournalDomainTurnAttribution(scope, cutTurnId, Number.MAX_SAFE_INTEGER)
    inspect(prior.messages ?? [], prior.opener)
  }

  return {
    automationIds: [...automationIds],
    keepWorkersOpenIds: [...keepWorkersOpenIds]
  }
}

/** Preserves host-only automation provenance on a continuation message from the interrupted turn it resumes. */
export function withInheritedTurnAutomationProvenance(
  scope: JournalSqlScope,
  body: AgentJournalMessageItem,
  sourceTurnItemId: string | undefined
): AgentJournalMessageItem {
  if (!sourceTurnItemId) {
    return body
  }
  const prior = readJournalDomainTurnAttribution(scope, sourceTurnItemId, Number.MAX_SAFE_INTEGER)
  const inherited = collectTurnAutomationProvenance(scope, prior.messages ?? [], prior.opener)
  if (inherited.automationIds.length === 0 && inherited.keepWorkersOpenIds.length === 0) {
    return body
  }
  const turnAutomationIds = [
    ...new Set([...(body.turnAutomationIds ?? []), ...inherited.automationIds])
  ]
  const turnAutomationKeepWorkersOpenIds = [
    ...new Set([...(body.turnAutomationKeepWorkersOpenIds ?? []), ...inherited.keepWorkersOpenIds])
  ]
  return {
    ...body,
    ...(turnAutomationIds.length > 0 ? { turnAutomationIds } : {}),
    ...(turnAutomationKeepWorkersOpenIds.length > 0 ? { turnAutomationKeepWorkersOpenIds } : {})
  }
}
