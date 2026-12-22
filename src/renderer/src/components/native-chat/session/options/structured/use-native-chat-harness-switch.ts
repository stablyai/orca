import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  harnessSwitchModelLabel,
  structuredTargetSelectionsEqual,
  type StructuredAgentSessionStagedTargetSelection
} from '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import { AGENT_SESSION_STAGED_TARGET_SELECTION_CAPABILITY } from '../../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  useHarnessSwitchAvailability,
  type NativeChatHarnessSwitchUnavailable,
  type NativeChatHarnessSwitchUnavailableReason
} from './use-harness-switch-availability'

export type { NativeChatHarnessSwitchUnavailable, NativeChatHarnessSwitchUnavailableReason }
import {
  pickedSwitchSummary,
  resolveHarnessSwitchCurrent,
  sendableTargetSelection,
  setStructuredSessionStagedTarget,
  type OptimisticHarnessSwitchState
} from './native-chat-harness-switch-rpc'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatHarnessSwitchControl } from './native-chat-harness-switch-control'
export type { NativeChatHarnessSwitchControl } from './native-chat-harness-switch-control'
import {
  readNativeChatComposerDraft,
  setNativeChatComposerTargetSelection,
  subscribeToNativeChatComposerDraft
} from '../../../drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '../../../drafts/native-chat-draft-scope'
import {
  queuedAgentSwitch,
  type QueuedMessageCard
} from '../../../../../../../shared/agent-session/view/structured-agent-session-queued-cards'

export function useNativeChatHarnessSwitch(args: {
  sessionId: string
  target: RuntimeClientTarget
  activeAgent: string
  fence?: number | null
  stagedTargetSelection?: StructuredAgentSessionStagedTargetSelection | null
  worktreeId?: string
  transportEnabled: boolean
  queuedCards?: readonly QueuedMessageCard[]
  hidePendingSwitchNotice?: boolean
  onSwitched?: () => void
}): NativeChatHarnessSwitchControl | null {
  const {
    sessionId,
    target,
    activeAgent,
    fence,
    stagedTargetSelection,
    worktreeId,
    transportEnabled,
    queuedCards,
    hidePendingSwitchNotice
  } = args
  const { released, supported, unavailable } = useHarnessSwitchAvailability(target)
  const stagedTargetCapability = useStructuredAgentSessionHostCapabilityState(
    target.kind === 'local' ? null : target,
    AGENT_SESSION_STAGED_TARGET_SELECTION_CAPABILITY,
    true
  )
  const stagedTargetSupported =
    supported && (target.kind === 'local' || stagedTargetCapability === 'supported')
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

  const [optimistic, setOptimistic] = useState<OptimisticHarnessSwitchState | null>(null)
  const requestSeqRef = useRef(0)
  const activeScopeRef = useRef(scopeKey)
  const latestHostStagedRef = useRef(stagedTargetSelection)
  useEffect(() => {
    activeScopeRef.current = scopeKey
    requestSeqRef.current += 1
  }, [scopeKey])
  useEffect(() => {
    latestHostStagedRef.current = stagedTargetSelection
  }, [stagedTargetSelection])
  const optimisticValid =
    optimistic !== null &&
    optimistic.scopeKey === scopeKey &&
    optimistic.fromAgent === activeAgent &&
    (optimistic.pending ||
      structuredTargetSelectionsEqual(
        stagedTargetSelection ?? undefined,
        optimistic.settledHostBaseline ?? undefined
      ))
  if (optimistic !== null && !optimisticValid) {
    setOptimistic(null)
  }
  const activeOptimistic = optimisticValid ? optimistic : null

  useEffect(() => {
    if (!watchesPick || !picked) {
      return
    }
    const staleForAgent = picked.agent === activeAgent || picked.pickedFromAgent !== activeAgent
    const clearedByHost =
      stagedTargetSupported && stagedTargetSelection === null && !activeOptimistic
    if (
      (staleForAgent || clearedByHost) &&
      readNativeChatComposerDraft(scopeKey).targetSelection === picked
    ) {
      setNativeChatComposerTargetSelection(scopeKey, undefined)
    }
  }, [
    activeAgent,
    activeOptimistic,
    picked,
    scopeKey,
    stagedTargetSelection,
    stagedTargetSupported,
    watchesPick
  ])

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
      const previousPicked = readNativeChatComposerDraft(scopeKey).targetSelection
      const nextDraft =
        agent === activeAgent
          ? undefined
          : {
              agent,
              ...(options ? { options } : {}),
              ...(modelLabel ? { modelLabel } : {}),
              pickedFromAgent: activeAgent
            }
      if (!setNativeChatComposerTargetSelection(scopeKey, nextDraft)) {
        return false
      }
      if (!stagedTargetSupported) {
        return true
      }
      const seq = ++requestSeqRef.current
      const callScope = scopeKey
      setOptimistic({
        scopeKey: callScope,
        fromAgent: activeAgent,
        target: nextDraft ?? null,
        pending: true
      })
      const nextTargetSelection: StructuredAgentSessionTargetSelection | null =
        agent === activeAgent ? null : { agent, ...(options ? { options } : {}) }
      const accepted = await setStructuredSessionStagedTarget({
        target,
        sessionId,
        fence,
        targetSelection: nextTargetSelection
      })
      if (requestSeqRef.current !== seq || activeScopeRef.current !== callScope) {
        return accepted
      }
      if (!accepted) {
        setOptimistic(null)
        setNativeChatComposerTargetSelection(callScope, previousPicked)
        return false
      }
      const hostNow = latestHostStagedRef.current
      setOptimistic(
        hostNow !== undefined &&
          structuredTargetSelectionsEqual(hostNow ?? undefined, nextTargetSelection ?? undefined)
          ? null
          : {
              scopeKey: callScope,
              fromAgent: activeAgent,
              target: nextDraft ?? null,
              pending: false,
              settledHostBaseline: hostNow ?? null
            }
      )
      return true
    },
    [
      activeAgent,
      fence,
      scopeKey,
      sessionId,
      stagedTargetSupported,
      target,
      transportEnabled,
      unavailable
    ]
  )

  const queuedSwitchAgent = queuedCards ? (queuedAgentSwitch(queuedCards)?.agent ?? null) : null

  return useMemo(() => {
    if (unavailable) {
      return {
        sessionId,
        activeAgent,
        pendingSwitch: null,
        selectedAgent: activeAgent,
        switching: false,
        target,
        ...(worktreeId ? { worktreeId } : {}),
        unavailable,
        switchTo,
        ...(hidePendingSwitchNotice ? { hidePendingSwitchNotice: true } : {})
      }
    }
    if (!supported) {
      return null
    }
    const current = resolveHarnessSwitchCurrent({
      activeAgent,
      picked,
      activeOptimistic,
      stagedTargetSelection,
      stagedTargetSupported
    })
    const sendReleased = transportEnabled && released
    return {
      sessionId,
      activeAgent,
      pendingSwitch: current
        ? {
            ...pickedSwitchSummary(current),
            ...(current.changedBy?.via ? { changedVia: current.changedBy.via } : {})
          }
        : null,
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
            targetModelLabel:
              current.modelLabel ??
              (current.options?.model
                ? harnessSwitchModelLabel(current.agent, current.options.model)
                : undefined)
          }
        : {}),
      ...(hidePendingSwitchNotice ? { hidePendingSwitchNotice: true } : {})
    }
  }, [
    unavailable,
    supported,
    released,
    activeAgent,
    picked,
    activeOptimistic,
    stagedTargetSelection,
    stagedTargetSupported,
    queuedSwitchAgent,
    target,
    sessionId,
    worktreeId,
    switchTo,
    transportEnabled,
    hidePendingSwitchNotice
  ])
}
