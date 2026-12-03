import { useCallback, useMemo, useState } from 'react'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { AgentSessionPendingProviderSwitchSummary } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'

export type NativeChatHarnessSwitchControl = {
  /** Currently active harness of this chat on the host. */
  activeAgent: string
  /** Staged harness while a running turn finishes on `activeAgent`, or null. */
  pendingSwitch: AgentSessionPendingProviderSwitchSummary | null
  /** Effective harness displayed in the composer switcher pill. */
  selectedAgent: string
  /** True while a composer selection is being applied. */
  switching: boolean
  /** Worktree owning this chat; used to load multi-agent inventory only when the popover opens. */
  worktreeId?: string
  /** Execution target owning this chat; used for remote detection when no worktreeId exists. */
  target?: RuntimeClientTarget
  /** Supplied entries for fixtures/tests; production loads lazily on popover open. */
  entries?: AgentPickerEntry[]
  /** Picks a composer-only target for the next queued message. */
  switchTo: (
    agent: string,
    options?: Readonly<Record<string, string>>,
    modelLabel?: string
  ) => Promise<boolean>
  targetSelection?: StructuredAgentSessionTargetSelection
  targetModelLabel?: string
  clearTargetSelection?: () => void
}

export function useNativeChatHarnessSwitch(args: {
  sessionId: string
  target: RuntimeClientTarget
  activeAgent: string
  pendingSwitch: AgentSessionPendingProviderSwitchSummary | null
  fence: number | null
  worktreeId?: string
  transportEnabled: boolean
  onSwitched?: () => void
}): NativeChatHarnessSwitchControl | null {
  const { target, activeAgent, worktreeId, transportEnabled } = args
  // Pass requireCurrentContact=true so closed remote chats read existing host status with 0 probes.
  const remoteSupported =
    useStructuredAgentSessionHostCapabilityState(
      target.kind === 'local' ? null : target,
      AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY,
      true
    ) === 'supported'
  const supported = target.kind === 'local' || remoteSupported
  const [targetSelection, setTargetSelection] = useState<StructuredAgentSessionTargetSelection>()
  const [targetModelLabel, setTargetModelLabel] = useState<string>()

  const switchTo = useCallback(
    async (
      agent: string,
      options?: Readonly<Record<string, string>>,
      modelLabel?: string
    ): Promise<boolean> => {
      if (!transportEnabled || !isAgentSessionProviderSwitchReleased()) {
        return false
      }
      if (agent === activeAgent) {
        setTargetSelection(undefined)
        setTargetModelLabel(undefined)
      } else {
        setTargetSelection({ agent, ...(options ? { options } : {}) })
        setTargetModelLabel(modelLabel)
      }
      return true
    },
    [activeAgent, transportEnabled]
  )

  return useMemo(() => {
    if (!supported) {
      return null
    }
    return {
      activeAgent,
      pendingSwitch: null,
      selectedAgent: targetSelection?.agent ?? activeAgent,
      switching: false,
      target,
      ...(worktreeId ? { worktreeId } : {}),
      switchTo,
      ...(targetSelection ? { targetSelection, targetModelLabel } : {}),
      clearTargetSelection: () => {
        setTargetSelection(undefined)
        setTargetModelLabel(undefined)
      }
    }
  }, [supported, activeAgent, targetSelection, targetModelLabel, target, worktreeId, switchTo])
}
