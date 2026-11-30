import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import type { AgentStatus } from '../../../../../../shared/agent-status/title/agent-title-core'
import { detectAgentStatusFromTitle } from '../../../../../../shared/agent-status/title/agent-title-status'
import { hermesNativeTitleStatus } from '../../../../../../shared/agent-status/title/providers/hermes-terminal-title'
import { jcodePaneTitleStatus } from '../../../../../../shared/agent-status/title/providers/jcode-terminal-title'
import { resolveExplicitTerminalTitleAgentType } from '../../../../../../shared/agent-status/title/terminal-title-agent-type'
import type { TerminalSideEffectFact } from '../../../../../../shared/terminal/output/terminal-side-effect-facts'
import { resolvePaneTitleDecision } from '../../titles/terminal-title-evidence'

export type TitleSideEffectFact = Extract<TerminalSideEffectFact, { kind: 'title' }>

export type PendingConsumerTitle = {
  fact: TitleSideEffectFact
  replay: boolean
}

function classifyTitleForCoalescing(
  fact: TitleSideEffectFact,
  ownerAgentType: AgentType | undefined
): {
  rawStatus: AgentStatus | null
  displayStatus: AgentStatus | null
  explicitAgent: ReturnType<typeof resolveExplicitTerminalTitleAgentType>
} {
  const decision = resolvePaneTitleDecision({
    normalizedTitle: fact.normalizedTitle,
    rawTitle: fact.rawTitle,
    displayOwnerAgentType: ownerAgentType
  })
  const providerStatus =
    hermesNativeTitleStatus(fact.rawTitle, ownerAgentType === 'hermes' ? 'hermes' : null) ??
    jcodePaneTitleStatus(fact.rawTitle, ownerAgentType)
  return {
    rawStatus: providerStatus ?? detectAgentStatusFromTitle(decision.rawTitle),
    displayStatus: providerStatus ?? detectAgentStatusFromTitle(decision.displayTitle),
    explicitAgent:
      resolveExplicitTerminalTitleAgentType(decision.rawTitle) ??
      resolveExplicitTerminalTitleAgentType(decision.displayTitle)
  }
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
  const prevClass = classifyTitleForCoalescing(prev.fact, ownerAgentType)
  const nextClass = classifyTitleForCoalescing(next.fact, ownerAgentType)
  return (
    prevClass.rawStatus === nextClass.rawStatus &&
    prevClass.displayStatus === nextClass.displayStatus &&
    prevClass.explicitAgent === nextClass.explicitAgent
  )
}
