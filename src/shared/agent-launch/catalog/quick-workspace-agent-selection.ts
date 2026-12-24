import type { TuiAgent } from './tui-agent'
import { isTuiAgentEnabled, pickTuiAgent, TUI_AGENT_AUTO_PICK_ORDER } from './tui-agent-selection'

/** `offeredAgentIds`: chosen agents that open as a chat without a CLI; auto-picks stay detected. */
export function pickQuickWorkspaceAgent(
  preferred: TuiAgent | 'blank' | null | undefined,
  detectedAgentIds: Iterable<TuiAgent> | null,
  disabledTuiAgents?: Iterable<unknown> | null,
  offeredAgentIds?: ReadonlySet<TuiAgent> | null,
  chosenUsable?: (agent: TuiAgent) => boolean
): TuiAgent | null {
  const candidates = detectedAgentIds ?? TUI_AGENT_AUTO_PICK_ORDER
  return pickTuiAgent(preferred, candidates, disabledTuiAgents, (agent) =>
    Boolean(offeredAgentIds?.has(agent) || chosenUsable?.(agent))
  )
}

export function resolveQuickWorkspaceAgentSelection({
  quickAgentOverride,
  preferredQuickAgent,
  disabledTuiAgents
}: {
  quickAgentOverride: TuiAgent | null | undefined
  preferredQuickAgent: TuiAgent | null
  disabledTuiAgents?: Iterable<unknown> | null
}): {
  quickAgent: TuiAgent | null
  quickAgentOverride: TuiAgent | null | undefined
} {
  if (quickAgentOverride === undefined || quickAgentOverride === null) {
    return {
      quickAgent: quickAgentOverride === undefined ? preferredQuickAgent : null,
      quickAgentOverride
    }
  }
  // An explicit pick outranks detection: an unsettled host inventory must not silently replace it.
  // Launch readiness still decides whether Create can submit the picked agent.
  if (isTuiAgentEnabled(quickAgentOverride, disabledTuiAgents)) {
    return { quickAgent: quickAgentOverride, quickAgentOverride }
  }
  return { quickAgent: preferredQuickAgent, quickAgentOverride: preferredQuickAgent }
}
