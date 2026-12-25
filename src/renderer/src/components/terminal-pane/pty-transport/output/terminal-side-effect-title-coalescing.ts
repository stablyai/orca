import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatus } from '../../../../../../shared/agent-status/title/agent-title-core'
import { detectAgentStatusFromTitle } from '../../../../../../shared/agent-status/title/agent-title-status'
import { hermesNativeTitleStatus } from '../../../../../../shared/agent-status/title/providers/hermes-terminal-title'
import { jcodePaneTitleStatus } from '../../../../../../shared/agent-status/title/providers/jcode-terminal-title'
import { resolveExplicitTerminalTitleAgentType } from '../../../../../../shared/agent-status/title/terminal-title-agent-type'
import type { TerminalSideEffectFact } from '../../../../../../shared/terminal/output/terminal-side-effect-facts'
import { resolvePaneTitleDecision } from '../../titles/terminal-title-evidence'

export type TitleSideEffectFact = Extract<TerminalSideEffectFact, { kind: 'title' }>

type PendingTitleClassification = {
  ownerAgentType: AgentType | undefined
  rawStatus: AgentStatus | null
  displayStatus: AgentStatus | null
  explicitAgent: ReturnType<typeof resolveExplicitTerminalTitleAgentType>
}

export type PendingConsumerTitle = {
  fact: TitleSideEffectFact
  replay: boolean
  classification?: PendingTitleClassification
}

function classifyTitleForCoalescing(
  fact: TitleSideEffectFact,
  ownerAgentType: AgentType | undefined
): PendingTitleClassification {
  const decision = resolvePaneTitleDecision({
    normalizedTitle: fact.normalizedTitle,
    rawTitle: fact.rawTitle,
    displayOwnerAgentType: ownerAgentType
  })
  const providerStatus =
    hermesNativeTitleStatus(fact.rawTitle, ownerAgentType === 'hermes' ? 'hermes' : null) ??
    jcodePaneTitleStatus(fact.rawTitle, ownerAgentType)
  return {
    ownerAgentType,
    rawStatus: providerStatus ?? detectAgentStatusFromTitle(decision.rawTitle),
    displayStatus: providerStatus ?? detectAgentStatusFromTitle(decision.displayTitle),
    explicitAgent:
      resolveExplicitTerminalTitleAgentType(decision.rawTitle) ??
      resolveExplicitTerminalTitleAgentType(decision.displayTitle)
  }
}

function getPendingTitleClassification(
  pending: PendingConsumerTitle,
  ownerAgentType: AgentType | undefined
): PendingTitleClassification {
  if (pending.classification && pending.classification.ownerAgentType === ownerAgentType) {
    return pending.classification
  }
  const computed = classifyTitleForCoalescing(pending.fact, ownerAgentType)
  pending.classification = computed
  return computed
}

export function canCoalescePendingTitle(
  prev: PendingConsumerTitle,
  next: PendingConsumerTitle,
  ownerAgentType: AgentType | undefined
): boolean {
  if (prev.replay !== next.replay) {
    return false
  }
  if (Boolean(prev.fact.staleWorkingTitleClear) !== Boolean(next.fact.staleWorkingTitleClear)) {
    return false
  }
  // Never collapse across an owner-aware classification or explicit-agent transition; completion and startup trackers rely on each edge.
  const prevClass = getPendingTitleClassification(prev, ownerAgentType)
  const nextClass = getPendingTitleClassification(next, ownerAgentType)
  return (
    prevClass.rawStatus === nextClass.rawStatus &&
    prevClass.displayStatus === nextClass.displayStatus &&
    prevClass.explicitAgent === nextClass.explicitAgent
  )
}
