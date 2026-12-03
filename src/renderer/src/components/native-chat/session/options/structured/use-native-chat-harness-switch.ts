import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { AgentSessionPendingProviderSwitchSummary } from '../../../../../../../shared/agent-session/agent-session-wire'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  readNativeChatComposerDraft,
  setNativeChatComposerTargetSelection,
  subscribeToNativeChatComposerDraft
} from '../../../drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '../../../drafts/native-chat-draft-scope'
import type { NativeChatComposerTargetSelection } from '../../../drafts/native-chat-composer-draft-storage'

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
  const { sessionId, target, activeAgent, worktreeId, transportEnabled } = args
  // Pass requireCurrentContact=true so closed remote chats read existing host status with 0 probes.
  const remoteSupported =
    useStructuredAgentSessionHostCapabilityState(
      target.kind === 'local' ? null : target,
      AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY,
      true
    ) === 'supported'
  const supported = target.kind === 'local' || remoteSupported
  // Why the draft: the pick must outlive remounts and restarts until a send carries it.
  const scopeKey = structuredAgentSessionDraftScopeKey(sessionId)
  const subscribe = useCallback(
    (listener: () => void) => subscribeToNativeChatComposerDraft(scopeKey, listener),
    [scopeKey]
  )
  const picked = useSyncExternalStore(
    subscribe,
    () => readNativeChatComposerDraft(scopeKey).targetSelection
  )

  const switchTo = useCallback(
    async (
      agent: string,
      options?: Readonly<Record<string, string>>,
      modelLabel?: string
    ): Promise<boolean> => {
      if (!transportEnabled || !isAgentSessionProviderSwitchReleased()) {
        return false
      }
      setNativeChatComposerTargetSelection(
        scopeKey,
        agent === activeAgent
          ? undefined
          : { agent, ...(options ? { options } : {}), ...(modelLabel ? { modelLabel } : {}) }
      )
      return true
    },
    [activeAgent, scopeKey, transportEnabled]
  )

  return useMemo(() => {
    if (!supported) {
      return null
    }
    // The chat already runs the picked agent once its switch commits.
    const current = picked && picked.agent !== activeAgent ? picked : undefined
    return {
      activeAgent,
      pendingSwitch: null,
      selectedAgent: current?.agent ?? activeAgent,
      switching: false,
      target,
      ...(worktreeId ? { worktreeId } : {}),
      switchTo,
      ...(current
        ? {
            targetSelection: sendableTargetSelection(current),
            targetModelLabel: current.modelLabel
          }
        : {})
    }
  }, [supported, activeAgent, picked, target, worktreeId, switchTo])
}

function sendableTargetSelection(
  picked: NativeChatComposerTargetSelection
): StructuredAgentSessionTargetSelection {
  return {
    agent: picked.agent,
    ...(picked.options ? { options: picked.options } : {}),
    ...(picked.permissionMode ? { permissionMode: picked.permissionMode } : {})
  }
}
