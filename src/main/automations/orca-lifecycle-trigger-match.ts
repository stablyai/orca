// Pure matching, visibility scoping, and event building for local Orca item and worker lifecycle triggers.
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import {
  isOrcaItemClosedStatus,
  isOrcaTrigger,
  type AutomationOrcaTrigger,
  type OrcaWorkerOutcome
} from '../../shared/automation-orca-triggers'
import type { BotItemStatus } from '../../shared/bots/bot-items'
import type {
  DispatchContextRow,
  WorkerDispatchRow
} from '../runtime/orchestration/db/orchestration-records'

export type OrcaItemStatusTransition = {
  eventId: number
  itemUid: string
  itemNumber: number
  title: string
  ownerBotId: string
  ownerBotName: string
  /** Teammates' Orca accounts the item acts for; null means the owner's own item. */
  actsForAccounts: readonly string[] | null
  fromStatus: BotItemStatus
  toStatus: BotItemStatus
  closeNote: string | null
  chatId: string
  chatTitle: string | null
  occurredAt: number
}

export type OrcaWorkerSettlement = {
  dispatchId: string
  taskId: string
  outcome: OrcaWorkerOutcome
  title: string | null
  agent: string | null
  itemNumbers: readonly number[]
  /** Bot whose own chat started the dispatch; null when started outside a bot chat. */
  starterBotId: string | null
  /** Teammates' Orca accounts the dispatch acts for; null means the owner's own dispatch. */
  actsForAccounts: readonly string[] | null
  reason: string | null
  result: string | null
  worktreeId: string | null
  occurredAt: number
}

export type MatchedOrcaAutomation = {
  automationId: string
  event: AutomationRunEvent
}

/** Terminal outcome of a dispatch/worker pair; null while still active. */
export function resolveSettledWorkerOutcome(
  dispatch: Pick<DispatchContextRow, 'status'> | undefined,
  worker: Pick<WorkerDispatchRow, 'state'> | undefined
): OrcaWorkerOutcome | null {
  if (!dispatch) {
    return null
  }
  if (worker?.state === 'stopped') {
    return 'stopped'
  }
  if (worker?.state === 'succeeded') {
    return 'succeeded'
  }
  if (worker?.state === 'failed') {
    return 'failed'
  }
  if (dispatch.status === 'completed') {
    return 'succeeded'
  }
  if (dispatch.status === 'failed' || dispatch.status === 'circuit_broken') {
    return 'failed'
  }
  return null
}

/** Owner automations see all items on this host; a teammate's automation sees only their own items on that bot. */
export function canAutomationSeeItemTransition(
  automation: Pick<Automation, 'bot'>,
  transition: Pick<OrcaItemStatusTransition, 'ownerBotId' | 'actsForAccounts'>
): boolean {
  if (!automation.bot) {
    return false
  }
  const teammate = automation.bot.home
  if (!teammate) {
    return true
  }
  return (
    transition.ownerBotId === automation.bot.botId &&
    Boolean(transition.actsForAccounts?.includes(teammate))
  )
}

/** Owner automations see all workers on this host; a teammate's automation sees only their own bot's workers acting for them. */
export function canAutomationSeeWorkerSettlement(
  automation: Pick<Automation, 'bot'>,
  settlement: Pick<OrcaWorkerSettlement, 'starterBotId' | 'actsForAccounts'>
): boolean {
  if (!automation.bot) {
    return false
  }
  const teammate = automation.bot.home
  if (!teammate) {
    return true
  }
  return (
    settlement.starterBotId === automation.bot.botId &&
    Boolean(settlement.actsForAccounts?.includes(teammate))
  )
}

export function matchesOrcaItemTrigger(
  trigger: AutomationOrcaTrigger,
  transition: OrcaItemStatusTransition
): boolean {
  if (trigger.event === 'worker_settled' || transition.fromStatus === transition.toStatus) {
    return false
  }
  if (trigger.event === 'item_closed' && !isOrcaItemClosedStatus(transition.toStatus)) {
    return false
  }
  if (trigger.item !== undefined && trigger.item !== transition.itemNumber) {
    return false
  }
  if (
    trigger.bot !== undefined &&
    transition.ownerBotName.toLowerCase() !== trigger.bot.toLowerCase() &&
    transition.ownerBotId !== trigger.bot
  ) {
    return false
  }
  if (trigger.status !== undefined && trigger.status !== transition.toStatus) {
    return false
  }
  return true
}

export function matchesOrcaWorkerTrigger(
  trigger: AutomationOrcaTrigger,
  settlement: OrcaWorkerSettlement
): boolean {
  if (trigger.event !== 'worker_settled') {
    return false
  }
  if (trigger.dispatch !== undefined && trigger.dispatch !== settlement.dispatchId) {
    return false
  }
  if (trigger.item !== undefined && !settlement.itemNumbers.includes(trigger.item)) {
    return false
  }
  if (trigger.outcome !== undefined && trigger.outcome !== settlement.outcome) {
    return false
  }
  return true
}

function buildItemRunEvent(
  trigger: Extract<AutomationOrcaTrigger, { event: 'item_closed' | 'item_status_changed' }>,
  transition: OrcaItemStatusTransition
): AutomationRunEvent {
  const details = [
    `Title: ${transition.title}`,
    ...(transition.closeNote ? [`Close note: ${transition.closeNote}`] : [])
  ].join('\n')
  return {
    triggerId: trigger.id,
    source: 'orca',
    event: trigger.event,
    key: `orca:${trigger.event}:${transition.itemUid}:e${transition.eventId}`,
    occurredAt: transition.occurredAt,
    place: `item #${transition.itemNumber}`,
    text: details,
    orca: {
      kind: 'item',
      itemNumber: transition.itemNumber,
      itemUid: transition.itemUid,
      title: transition.title,
      botId: transition.ownerBotId,
      botName: transition.ownerBotName,
      fromStatus: transition.fromStatus,
      toStatus: transition.toStatus,
      ...(transition.closeNote ? { closeNote: transition.closeNote } : {}),
      chatId: transition.chatId,
      ...(transition.chatTitle ? { chatTitle: transition.chatTitle } : {})
    }
  }
}

function buildWorkerRunEvent(
  trigger: Extract<AutomationOrcaTrigger, { event: 'worker_settled' }>,
  settlement: OrcaWorkerSettlement
): AutomationRunEvent {
  const details = [
    ...(settlement.title ? [`Task: ${settlement.title}`] : []),
    ...(settlement.result ? [`Summary: ${settlement.result}`] : []),
    ...(settlement.reason && settlement.reason !== settlement.result
      ? [`Reason: ${settlement.reason}`]
      : [])
  ].join('\n')
  return {
    triggerId: trigger.id,
    source: 'orca',
    event: 'worker_settled',
    key: `orca:worker_settled:${settlement.dispatchId}:${settlement.outcome}`,
    occurredAt: settlement.occurredAt,
    place: `dispatch ${settlement.dispatchId}`,
    ...(details ? { text: details } : {}),
    orca: {
      kind: 'worker',
      dispatchId: settlement.dispatchId,
      taskId: settlement.taskId,
      outcome: settlement.outcome,
      ...(settlement.title ? { title: settlement.title } : {}),
      ...(settlement.agent ? { agent: settlement.agent } : {}),
      ...(settlement.itemNumbers.length > 0 ? { itemNumbers: [...settlement.itemNumbers] } : {}),
      ...(settlement.reason ? { reason: settlement.reason } : {}),
      ...(settlement.worktreeId ? { worktreeId: settlement.worktreeId } : {})
    }
  }
}

/** Matches every enabled automation interested in `transition`, at most once per automation. */
export function matchOrcaItemAutomations(
  automations: readonly Pick<Automation, 'id' | 'enabled' | 'createdAt' | 'bot' | 'on'>[],
  transition: OrcaItemStatusTransition
): MatchedOrcaAutomation[] {
  const matched: MatchedOrcaAutomation[] = []
  for (const automation of automations) {
    if (
      !automation.enabled ||
      transition.occurredAt < automation.createdAt ||
      !canAutomationSeeItemTransition(automation, transition)
    ) {
      continue
    }
    const trigger = (automation.on ?? []).find(
      (
        rule
      ): rule is Extract<AutomationOrcaTrigger, { event: 'item_closed' | 'item_status_changed' }> =>
        isOrcaTrigger(rule) &&
        rule.event !== 'worker_settled' &&
        matchesOrcaItemTrigger(rule, transition)
    )
    if (trigger) {
      matched.push({ automationId: automation.id, event: buildItemRunEvent(trigger, transition) })
    }
  }
  return matched
}

/** Matches every enabled automation interested in `settlement`, at most once per automation. */
export function matchOrcaWorkerAutomations(
  automations: readonly Pick<Automation, 'id' | 'enabled' | 'createdAt' | 'bot' | 'on'>[],
  settlement: OrcaWorkerSettlement
): MatchedOrcaAutomation[] {
  const matched: MatchedOrcaAutomation[] = []
  for (const automation of automations) {
    if (
      !automation.enabled ||
      settlement.occurredAt < automation.createdAt ||
      !canAutomationSeeWorkerSettlement(automation, settlement)
    ) {
      continue
    }
    const trigger = (automation.on ?? []).find(
      (rule): rule is Extract<AutomationOrcaTrigger, { event: 'worker_settled' }> =>
        isOrcaTrigger(rule) &&
        rule.event === 'worker_settled' &&
        matchesOrcaWorkerTrigger(rule, settlement)
    )
    if (trigger) {
      matched.push({ automationId: automation.id, event: buildWorkerRunEvent(trigger, settlement) })
    }
  }
  return matched
}
