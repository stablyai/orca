import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { callBotRpc, type BotRef } from '@/lib/bot-hosts'
import type { NativeChatComposerPickedSwitch } from '../controls/native-chat-harness-switcher-options'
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
import {
  queuedAgentSwitch,
  type QueuedMessageCard
} from '../../../../../../../shared/agent-session/view/structured-agent-session-queued-cards'

export type NativeChatHarnessSwitchUnavailableReason = 'host-unsupported' | 'host-unreachable'

export type NativeChatHarnessSwitchUnavailable = {
  environmentId: string
  reason: NativeChatHarnessSwitchUnavailableReason
}

export type NativeChatHarnessSwitchControl = {
  /** Currently active harness of this chat on the host. */
  activeAgent: string
  /** The pick of another agent the next send carries, or null. */
  pendingSwitch: NativeChatComposerPickedSwitch | null
  /** First waiting queued card that will move the chat to another agent, or null. */
  queuedSwitch?: { agent: string } | null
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
  /** True when this session is a bot chat whose UI switcher is enabled ahead of general release. */
  allowProviderSwitch?: boolean
  /** Why another agent can't be picked here; absent when it can. */
  unavailable?: NativeChatHarnessSwitchUnavailable
}

export function useNativeChatHarnessSwitch(args: {
  sessionId: string
  target: RuntimeClientTarget
  activeAgent: string
  worktreeId?: string
  transportEnabled: boolean
  /** Bot owning this chat; when idle, switches apply immediately via `bots.chat.setAgent`. */
  bot?: BotRef | null
  /** True for bot chats so the agent switcher is enabled even when global switch release is off. */
  allowProviderSwitch?: boolean
  /** The chat's send state: a send that steers the running turn leaves the pick for a later one. */
  controller?: { hostRunsTurn: boolean; sendsQueue: boolean }
  queuedCards?: readonly QueuedMessageCard[]
  onSwitched?: () => void
}): NativeChatHarnessSwitchControl | null {
  const {
    sessionId,
    target,
    activeAgent,
    worktreeId,
    transportEnabled,
    bot,
    allowProviderSwitch,
    controller,
    queuedCards
  } = args
  const nextSendSteers =
    controller && structuredAgentSessionSendSteers(controller.hostRunsTurn, controller.sendsQueue)
  // Pass requireCurrentContact=true so closed remote chats read existing host status with 0 probes.
  const remoteCapability = useStructuredAgentSessionHostCapabilityState(
    target.kind === 'local' ? null : target,
    AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY,
    true
  )
  const released = isAgentSessionProviderSwitchReleased()
  const supported = target.kind === 'local' || remoteCapability === 'supported'
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const unavailable = useMemo<NativeChatHarnessSwitchUnavailable | undefined>(() => {
    if (!released || environmentId === null || remoteCapability === 'supported') {
      return undefined
    }
    return {
      environmentId,
      reason: remoteCapability === 'unknown' ? 'host-unreachable' : 'host-unsupported'
    }
  }, [released, environmentId, remoteCapability])
  // Why the draft: the pick must outlive remounts and restarts until a send carries it.
  const scopeKey = structuredAgentSessionDraftScopeKey(sessionId)
  const switchAllowed = Boolean(allowProviderSwitch) || released
  // Unreleased or unsupported, nothing reads a pick, so typing never wakes this hook.
  const watchesPick = supported && switchAllowed
  const subscribe = useCallback(
    (listener: () => void) =>
      watchesPick ? subscribeToNativeChatComposerDraft(scopeKey, listener) : () => {},
    [scopeKey, watchesPick]
  )
  const picked = useSyncExternalStore(subscribe, () =>
    watchesPick ? readNativeChatComposerDraft(scopeKey).targetSelection : undefined
  )

  // Discard a stored pick once the chat moves away from the agent it was stamped against, without clobbering a newer pick.
  useEffect(() => {
    if (!watchesPick || !picked) {
      return
    }
    if (picked.agent === activeAgent || picked.pickedFromAgent !== activeAgent) {
      if (readNativeChatComposerDraft(scopeKey).targetSelection === picked) {
        setNativeChatComposerTargetSelection(scopeKey, undefined)
      }
    }
  }, [activeAgent, picked, scopeKey, watchesPick])

  const switchTo = useCallback(
    async (
      agent: string,
      options?: Readonly<Record<string, string>>,
      modelLabel?: string
    ): Promise<boolean> => {
      if (unavailable) {
        return agent === activeAgent
      }
      if (!transportEnabled || !switchAllowed) {
        return false
      }
      if (bot && !controller?.hostRunsTurn && agent !== activeAgent) {
        try {
          await callBotRpc(bot, 'bots.chat.setAgent', {
            botId: bot.id,
            chatId: sessionId,
            agent,
            ...(options?.model ? { model: options.model } : {}),
            ...(options?.effort ? { effort: options.effort } : {}),
            ...(options ? { options } : {})
          })
          setNativeChatComposerTargetSelection(scopeKey, undefined)
          return true
        } catch {
          // Fall back to queued target selection on next send (e.g. turn started or older host).
        }
      }
      // A pick of the running agent clears the stored pick; every send carries { agent: activeAgent } by default.
      return setNativeChatComposerTargetSelection(
        scopeKey,
        agent === activeAgent
          ? undefined
          : {
              agent,
              ...(options ? { options } : {}),
              ...(modelLabel ? { modelLabel } : {}),
              pickedFromAgent: activeAgent
            }
      )
    },
    [
      activeAgent,
      bot,
      controller?.hostRunsTurn,
      scopeKey,
      sessionId,
      switchAllowed,
      transportEnabled,
      unavailable
    ]
  )

  const queuedSwitchAgent = queuedCards ? (queuedAgentSwitch(queuedCards)?.agent ?? null) : null

  return useMemo(() => {
    if (unavailable) {
      return {
        activeAgent,
        pendingSwitch: null,
        selectedAgent: activeAgent,
        switching: false,
        target,
        ...(worktreeId ? { worktreeId } : {}),
        unavailable,
        switchTo
      }
    }
    if (!supported) {
      return null
    }
    // Only picks stamped against the current agent apply; once the chat moves, stale picks stop applying.
    const current =
      picked && picked.agent !== activeAgent && picked.pickedFromAgent === activeAgent
        ? picked
        : undefined
    const sendReleased = transportEnabled && switchAllowed
    return {
      activeAgent,
      pendingSwitch: current ? pickedSwitchSummary(current) : null,
      queuedSwitch: queuedSwitchAgent ? { agent: queuedSwitchAgent } : null,
      selectedAgent: current?.agent ?? activeAgent,
      switching: false,
      target,
      ...(worktreeId ? { worktreeId } : {}),
      switchTo,
      ...(allowProviderSwitch ? { allowProviderSwitch: true } : {}),
      ...(nextSendSteers ? { nextSendSteers } : {}),
      ...(sendReleased
        ? {
            targetSelection: current ? sendableTargetSelection(current) : { agent: activeAgent }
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
    unavailable,
    supported,
    activeAgent,
    allowProviderSwitch,
    picked,
    queuedSwitchAgent,
    target,
    worktreeId,
    switchAllowed,
    switchTo,
    transportEnabled,
    nextSendSteers
  ])
}

function pickedSwitchSummary(
  picked: NativeChatComposerTargetSelection
): NativeChatComposerPickedSwitch {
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
