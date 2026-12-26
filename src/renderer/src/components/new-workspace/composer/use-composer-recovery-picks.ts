import { useState } from 'react'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { composerRecoveryPicks, type ComposerModalData } from './composer-modal-data'

/** The quick tab's agent pick and agent copy pick, seeded once from a Reopen snapshot. */
export function useComposerRecoveryPicks(recovery: ComposerModalData['recovery']) {
  const [recovered] = useState(() => composerRecoveryPicks(recovery))
  const [quickAgentPick, setQuickAgentPick] = useState(recovered.pick)
  const [agentCopyPick, setAgentCopyPick] = useState(recovered.copy)
  /** The picks that belong to the agent the form shows; a fallback agent starts as itself. */
  const picksFor = (quickAgent: TuiAgent | null) => {
    const agentCopy = agentCopyPick?.agent === quickAgent ? agentCopyPick.copy : null
    const onAgentCopyChange = (copy: string | null): void => {
      setAgentCopyPick(copy && quickAgent ? { agent: quickAgent, copy } : null)
      // A surface named for one runner is not another's: each opens on its own until one is named.
      setQuickAgentPick((pick) =>
        pick.agent === quickAgent ? { ...pick, surface: undefined } : pick
      )
    }
    return {
      quickAgentSurface: quickAgentPick.agent === quickAgent ? quickAgentPick.surface : undefined,
      agentCopy,
      agentCopyProps: { agentCopy, onAgentCopyChange }
    }
  }
  return { quickAgentPick, setQuickAgentPick, picksFor }
}
