import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { isRemoteServerOlderThanClientVersion } from '../../../../../../../shared/remote-runtime/host-updates/remote-server-version-skew'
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

export type NativeChatHarnessSwitchUnavailableReason =
  | 'host-outdated'
  | 'host-off'
  | 'host-unreachable'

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
  /** Why another agent can't be picked here; absent when it can. */
  unavailable?: NativeChatHarnessSwitchUnavailable
}

let cachedClientAppVersion: string | null = null
let clientAppVersionPromise: Promise<string | null> | null = null

function readClientAppVersionOnce(): Promise<string | null> {
  if (cachedClientAppVersion !== null) {
    return Promise.resolve(cachedClientAppVersion)
  }
  clientAppVersionPromise ??= Promise.resolve(window.api?.updater?.getVersion?.())
    .then((version) => {
      const trimmed = typeof version === 'string' ? version.trim() : ''
      cachedClientAppVersion = trimmed || null
      return cachedClientAppVersion
    })
    .catch(() => null)
    .finally(() => {
      clientAppVersionPromise = null
    })
  return clientAppVersionPromise
}

function useClientAppVersion(enabled: boolean): string | null {
  const [version, setVersion] = useState<string | null>(() => cachedClientAppVersion)
  useEffect(() => {
    if (!enabled || cachedClientAppVersion !== null) {
      return
    }
    let cancelled = false
    void readClientAppVersionOnce().then((resolved) => {
      if (!cancelled && resolved !== null) {
        setVersion(resolved)
      }
    })
    return () => {
      cancelled = true
    }
  }, [enabled])
  return cachedClientAppVersion ?? version
}

export function resetClientAppVersionForTests(): void {
  cachedClientAppVersion = null
  clientAppVersionPromise = null
}

export function useNativeChatHarnessSwitch(args: {
  sessionId: string
  target: RuntimeClientTarget
  activeAgent: string
  worktreeId?: string
  transportEnabled: boolean
  queuedCards?: readonly QueuedMessageCard[]
  onSwitched?: () => void
}): NativeChatHarnessSwitchControl | null {
  const { sessionId, target, activeAgent, worktreeId, transportEnabled, queuedCards } = args
  // Pass requireCurrentContact=true so closed remote chats read existing host status with 0 probes.
  const remoteCapability = useStructuredAgentSessionHostCapabilityState(
    target.kind === 'local' ? null : target,
    AGENT_SESSION_SWITCH_PROVIDER_CAPABILITY,
    true
  )
  const released = isAgentSessionProviderSwitchReleased()
  const supported = target.kind === 'local' || remoteCapability === 'supported'
  const environmentId = target.kind === 'environment' ? target.environmentId : null
  const needHostVersion = released && environmentId !== null && remoteCapability === 'unsupported'
  const hostAppVersion = useRuntimeHostStatusViewSelector(
    needHostVersion ? environmentId : null,
    (entry) => entry?.status?.appVersion?.trim() || entry?.appVersion?.trim() || null
  )
  const clientAppVersion = useClientAppVersion(needHostVersion && hostAppVersion !== null)
  const unavailable = useMemo<NativeChatHarnessSwitchUnavailable | undefined>(() => {
    if (!released || environmentId === null || remoteCapability === 'supported') {
      return undefined
    }
    const reason: NativeChatHarnessSwitchUnavailableReason =
      remoteCapability === 'unknown'
        ? 'host-unreachable'
        : isRemoteServerOlderThanClientVersion(hostAppVersion, clientAppVersion)
          ? 'host-outdated'
          : 'host-off'
    return { environmentId, reason }
  }, [released, environmentId, remoteCapability, hostAppVersion, clientAppVersion])
  // Why the draft: the pick must outlive remounts and restarts until a send carries it.
  const scopeKey = structuredAgentSessionDraftScopeKey(sessionId)
  // Unreleased or unsupported, nothing reads a pick, so typing never wakes this hook.
  const watchesPick = supported && released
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
      if (unavailable) {
        return agent === activeAgent
      }
      if (!transportEnabled || !isAgentSessionProviderSwitchReleased()) {
        return false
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
    [activeAgent, scopeKey, unavailable, transportEnabled]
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
    const sendReleased = transportEnabled && released
    return {
      activeAgent,
      pendingSwitch: current ? pickedSwitchSummary(current) : null,
      queuedSwitch: queuedSwitchAgent ? { agent: queuedSwitchAgent } : null,
      selectedAgent: current?.agent ?? activeAgent,
      switching: false,
      target,
      ...(worktreeId ? { worktreeId } : {}),
      switchTo,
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
    released,
    activeAgent,
    picked,
    queuedSwitchAgent,
    target,
    worktreeId,
    switchTo,
    transportEnabled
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
