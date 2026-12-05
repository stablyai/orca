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
import { structuredAgentSessionSendSteers } from '../../../queue/structured-agent-session-queue-request'

export type NativeChatHarnessSwitchControl = {
  /** Currently active harness of this chat on the host. */
  activeAgent: string
  /** The pick of another agent the next send carries, or null. */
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
  /** Picks the composer's agent; every later send targets it until the next pick. */
  switchTo: (
    agent: string,
    options?: Readonly<Record<string, string>>,
    modelLabel?: string
  ) => Promise<boolean>
  /** What each send carries while switching is released: the pick, or the chat's own agent. */
  targetSelection?: StructuredAgentSessionTargetSelection
  /** Set only while the pick names another agent than the chat runs. */
  pickedTargetSelection?: StructuredAgentSessionTargetSelection
  targetModelLabel?: string
  /** A send now steers the running turn, so the pick waits for a later message. */
  nextSendSteers?: boolean
}

export function useNativeChatHarnessSwitch(args: {
  sessionId: string
  target: RuntimeClientTarget
  activeAgent: string
  pendingSwitch: AgentSessionPendingProviderSwitchSummary | null
  worktreeId?: string
  transportEnabled: boolean
  /** The chat's send state: a send that steers the running turn leaves the pick for a later one. */
  controller?: { hostRunsTurn: boolean; sendsQueue: boolean }
  onSwitched?: () => void
}): NativeChatHarnessSwitchControl | null {
  const { sessionId, target, activeAgent, worktreeId, transportEnabled, controller } = args
  const nextSendSteers =
    controller && structuredAgentSessionSendSteers(controller.hostRunsTurn, controller.sendsQueue)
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
  // Unreleased or unsupported, nothing reads a pick, so typing never wakes this hook.
  const watchesPick = supported && isAgentSessionProviderSwitchReleased()
  const subscribe = useCallback(
    (listener: () => void) =>
      watchesPick ? subscribeToNativeChatComposerDraft(scopeKey, listener) : () => {},
    [scopeKey, watchesPick]
  )
  const picked = useSyncExternalStore(subscribe, () =>
    watchesPick ? readNativeChatComposerDraft(scopeKey).targetSelection : undefined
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
      // A pick of the chat's own agent is kept too: a card queued behind another pick must come back.
      return setNativeChatComposerTargetSelection(scopeKey, {
        agent,
        ...(options ? { options } : {}),
        ...(modelLabel ? { modelLabel } : {})
      })
    },
    [scopeKey, transportEnabled]
  )

  return useMemo(() => {
    if (!supported) {
      return null
    }
    // Same-agent model and effort apply live, so a pick of the running agent sends only its id.
    const current = picked && picked.agent !== activeAgent ? picked : undefined
    const released = transportEnabled && isAgentSessionProviderSwitchReleased()
    return {
      activeAgent,
      pendingSwitch: current ? pickedSwitchSummary(current) : null,
      selectedAgent: current?.agent ?? activeAgent,
      switching: false,
      target,
      ...(worktreeId ? { worktreeId } : {}),
      switchTo,
      ...(nextSendSteers ? { nextSendSteers } : {}),
      ...(released
        ? {
            // A running-agent pick keeps only the levels its session couldn't set live.
            targetSelection: current
              ? sendableTargetSelection(current)
              : picked?.agent === activeAgent && picked.options
                ? sendableTargetSelection(picked)
                : { agent: activeAgent }
          }
        : {}),
      ...(current
        ? {
            pickedTargetSelection: sendableTargetSelection(current),
            targetModelLabel: current.modelLabel
          }
        : {})
    }
  }, [
    supported,
    activeAgent,
    picked,
    target,
    worktreeId,
    switchTo,
    transportEnabled,
    nextSendSteers
  ])
}

function pickedSwitchSummary(
  picked: NativeChatComposerTargetSelection
): AgentSessionPendingProviderSwitchSummary {
  const { model, effort, fastMode, serviceTier } = picked.options ?? {}
  return {
    agent: picked.agent,
    ...(model ? { model } : {}),
    ...(effort ? { effort } : {}),
    ...(fastMode ? { fastMode } : {}),
    ...(serviceTier ? { serviceTier } : {})
  }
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
