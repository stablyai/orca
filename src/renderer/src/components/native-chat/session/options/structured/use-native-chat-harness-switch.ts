import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { toast } from 'sonner'
import type { AgentSessionWriteFailure } from '#shared/agent-session/failures/agent-session-write-failure'
import { translate } from '@/i18n/i18n'
import { agentSessionWriteFailureText } from '@/lib/agent-session/failure-text/agent-session-write-notice-text'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { rememberChosenModel } from '@/lib/agent-session/options/native-chat-session-option-settings-write'
import { isAgentSessionProviderSwitchReleased } from '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  harnessSwitchModelLabel,
  structuredTargetSelectionsEqual,
  type AgentSessionChangeSurface,
  type StructuredAgentSessionStagedTargetSelection
} from '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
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
import type { NativeChatComposerPickedSwitch } from '../controls/native-chat-harness-switcher-options'
import type { RuntimeClientTarget } from '../../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import type { StructuredAgentSessionTargetSelection } from '../../../../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  readNativeChatComposerDraft,
  readNativeChatComposerTargetSelection,
  setNativeChatComposerTargetSelection,
  subscribeToNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import {
  queuedAgentSwitch,
  type QueuedMessageCard
} from '../../../../../../../shared/agent-session/view/structured-agent-session-queued-cards'

export type NativeChatHarnessSwitchControl = {
  /** Currently active harness of this chat on the host. */
  activeAgent: string
  /** The pick of another agent the next send carries, or null; `changedVia` names a stage made outside this chat. */
  pendingSwitch:
    | (NativeChatComposerPickedSwitch & { changedVia?: AgentSessionChangeSurface })
    | null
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
    modelLabel?: string,
    confirmedHomeSwitch?: boolean
  ) => Promise<boolean>
  /** What each send carries while switching is released: the pick, or the chat's own agent. */
  targetSelection?: StructuredAgentSessionTargetSelection
  /** Set only while the pick names another agent than the chat runs. */
  pickedTargetSelection?: StructuredAgentSessionTargetSelection
  clearingPick?: boolean
  targetModelLabel?: string
  /** Why another agent can't be picked here; absent when it can. */
  unavailable?: NativeChatHarnessSwitchUnavailable
  /** Suppress pre-work switch banners/tooltips when no turn has started yet. */
  hidePendingSwitchNotice?: boolean
}

function switchFailureText(clearing: boolean, failure?: AgentSessionWriteFailure): string {
  if (clearing) {
    return failure?.kind === 'unconfirmed'
      ? translate(
          'components.native-chat.harnessSwitch.clearUnconfirmed',
          "Orca couldn't confirm the pending agent switch was cleared. Check the chat."
        )
      : translate(
          'components.native-chat.harnessSwitch.clearFailed',
          "The pending agent switch wasn't cleared."
        )
  }
  return failure
    ? agentSessionWriteFailureText(failure, 'option')
    : translate(
        'components.native-chat.harnessSwitch.saveFailed',
        "Couldn't save the agent switch. Try again."
      )
}

type DraftPick = ReturnType<typeof readNativeChatComposerTargetSelection>
type Fence = number | null
type PickStamp = { watermark: Fence; providerFence: Fence }
type ScopePick = { key: string; pick: NonNullable<DraftPick>; stamp: PickStamp }
type OptState = OptimisticHarnessSwitchState & { fromWatermark: Fence; anchor: object }

// Newer requests may still hold a rejected or cleared pick as their rollback target.
const discardedPicks = new WeakMap<NonNullable<DraftPick>, DraftPick>()
const pickedAtFence = new WeakMap<NonNullable<DraftPick>, PickStamp>()
const optimisticAnchors = new WeakMap<object, number>()

function syncPick(key: string, prev: ScopePick | null, next: DraftPick): ScopePick | null {
  const sc = prev?.key === key ? prev : null
  if (!next || (sc && next === sc.pick)) {
    return next ? sc : null
  }
  const same =
    sc &&
    structuredTargetSelectionsEqual(sc.pick, next) &&
    sc.pick.modelLabel === next.modelLabel &&
    sc.pick.pickedFromAgent === next.pickedFromAgent &&
    sc.pick.pickedOnHost === next.pickedOnHost
  const stamp = pickedAtFence.get(next) ?? (same ? sc.stamp : undefined)
  return stamp ? (pickedAtFence.set(next, stamp), { key, pick: next, stamp }) : null
}

function retainedPick(pick: DraftPick): DraftPick {
  let current = pick
  while (current && discardedPicks.has(current)) {
    current = discardedPicks.get(current)
  }
  return current
}

function discardPick(scopeKey: string, rejected: DraftPick, previous?: DraftPick): void {
  if (rejected) {
    if (discardedPicks.has(rejected)) {
      return
    }
    discardedPicks.set(rejected, previous)
  }
  if (readNativeChatComposerDraft(scopeKey).targetSelection === rejected) {
    setNativeChatComposerTargetSelection(scopeKey, retainedPick(previous))
  }
}

function confirmClear(scopeKey: string, hostId: string, previous: DraftPick): void {
  const cleared = retainedPick(previous)
  if (cleared && (!cleared.pickedOnHost || cleared.pickedOnHost === hostId)) {
    discardPick(scopeKey, cleared)
  }
}

function useHarnessSwitchRequests(key: string, activeAgent: string, fence: Fence, wm: Fence) {
  const requests = useRef({ key, watermark: wm, latest: 0, lastClear: 0 })
  const mounted = useRef(false)
  const failureToast = useRef<string | number | null>(null)
  const clearFailure = useCallback(() => {
    if (failureToast.current !== null) {
      toast.dismiss(failureToast.current)
      failureToast.current = null
    }
  }, [])
  useLayoutEffect(() => {
    mounted.current = true
    return () => ((mounted.current = false), clearFailure())
  }, [key, clearFailure])
  useLayoutEffect(() => {
    // Activity reconnects effects when the same chat is shown again.
    const prev = requests.current
    if (prev.key !== key || (prev.watermark !== null && fence !== null && fence > prev.watermark)) {
      requests.current = { key, watermark: wm, latest: prev.latest + 1, lastClear: 0 }
    } else if (prev.watermark === null && fence !== null) {
      prev.watermark = fence
    }
  }, [key, fence, wm])
  const beginSwitch = useCallback(
    (agent: string, hasPick: boolean) => {
      clearFailure()
      return (failure?: AgentSessionWriteFailure) => {
        // A live setting write also clears the host pick, even when nothing is staged.
        if (mounted.current && (agent !== activeAgent || hasPick)) {
          failureToast.current = toast.error(switchFailureText(agent === activeAgent, failure))
        }
        return false
      }
    },
    [activeAgent, clearFailure]
  )
  const trackRequest = useCallback((clearing: boolean, watermark: number | null) => {
    const seq = ++requests.current.latest
    requests.current.watermark = watermark
    if (clearing) {
      requests.current.lastClear = seq
    }
    return {
      isLatest: () => requests.current.latest === seq,
      isLastClear: () => requests.current.lastClear === seq
    }
  }, [])
  return { trackRequest, beginSwitch }
}

export function useNativeChatHarnessSwitch(args: {
  sessionId: string
  target: RuntimeClientTarget
  activeAgent: string
  fence?: number | null
  providerSwitchFence?: number | null
  stagedTargetSelection?: StructuredAgentSessionStagedTargetSelection | null
  worktreeId?: string
  transportEnabled: boolean
  queuedCards?: readonly QueuedMessageCard[]
  hidePendingSwitchNotice?: boolean
  onSwitched?: () => void
}): NativeChatHarnessSwitchControl | null {
  const { sessionId, target, activeAgent, fence, providerSwitchFence, worktreeId } = args
  const { stagedTargetSelection, transportEnabled, queuedCards, hidePendingSwitchNotice } = args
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
  const hostId = getRuntimeTargetHostId(target)
  // Unreleased or unsupported, nothing reads a pick, so typing never wakes this hook.
  const watchesPick = supported && released
  const pickScope = JSON.stringify([scopeKey, hostId])
  const committedPickRef = useRef<ScopePick | null>(null)
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!watchesPick) {
        return () => {}
      }
      const unsub = subscribeToNativeChatComposerDraft(scopeKey, () => {
        const next = readNativeChatComposerTargetSelection(scopeKey, hostId)
        committedPickRef.current = syncPick(pickScope, committedPickRef.current, next)
        listener()
      })
      return () => (unsub(), void (committedPickRef.current = null))
    },
    [scopeKey, hostId, pickScope, watchesPick]
  )
  const picked = useSyncExternalStore(subscribe, () =>
    watchesPick ? readNativeChatComposerTargetSelection(scopeKey, hostId) : undefined
  )

  const switchFence = providerSwitchFence ?? null
  const pickWatermark =
    switchFence === null ? (fence ?? null) : Math.max(switchFence, fence ?? switchFence)
  const [optimistic, setOptimistic] = useState<OptState | null>(null)
  const reqKey = JSON.stringify([scopeKey, hostId, activeAgent])
  const req = useHarnessSwitchRequests(reqKey, activeAgent, switchFence, pickWatermark)
  const { trackRequest, beginSwitch } = req
  const latestHostStagedRef = useRef(stagedTargetSelection)
  const optimisticValid =
    optimistic !== null &&
    optimistic.scopeKey === scopeKey &&
    optimistic.hostId === hostId &&
    optimistic.fromAgent === activeAgent &&
    (switchFence === null ||
      switchFence <=
        (optimistic.fromWatermark ??
          optimisticAnchors.get(optimistic.anchor) ??
          (optimistic.target ? pickedAtFence.get(optimistic.target)?.watermark : null) ??
          Infinity)) &&
    (optimistic.pending ||
      structuredTargetSelectionsEqual(
        stagedTargetSelection ?? undefined,
        optimistic.settledHostBaseline ?? undefined
      ))
  useEffect(() => {
    latestHostStagedRef.current = stagedTargetSelection
    if (optimistic && !optimisticValid) {
      setOptimistic((cur) => (cur === optimistic ? null : cur))
    } else if (optimistic && switchFence !== null && optimistic.fromWatermark === null) {
      const a = optimistic.anchor
      optimisticAnchors.set(a, optimisticAnchors.get(a) ?? switchFence)
    }
  }, [stagedTargetSelection, optimistic, optimisticValid, switchFence])
  const activeOptimistic = optimisticValid ? optimistic : null

  const pickedStamp = switchFence !== null && picked ? pickedAtFence.get(picked) : undefined
  const staleForFence = switchFence !== null && (pickedStamp?.watermark ?? Infinity) < switchFence
  const behindPick = switchFence !== null && (pickedStamp?.providerFence ?? -Infinity) > switchFence
  useEffect(() => {
    if (!watchesPick || !picked) {
      committedPickRef.current = null
      return
    }
    if (!behindPick) {
      if (
        picked.agent === activeAgent ||
        picked.pickedFromAgent !== activeAgent ||
        staleForFence ||
        (stagedTargetSupported && stagedTargetSelection === null && !activeOptimistic)
      ) {
        committedPickRef.current = null
        if (readNativeChatComposerDraft(scopeKey).targetSelection === picked) {
          setNativeChatComposerTargetSelection(scopeKey, undefined)
        }
        return
      }
      if (switchFence !== null) {
        const stamp = pickedAtFence.get(picked)
        if (!stamp) {
          pickedAtFence.set(picked, { watermark: switchFence, providerFence: switchFence })
        } else if ((stamp.providerFence ?? -Infinity) < switchFence) {
          stamp.watermark = stamp.watermark ?? switchFence
          stamp.providerFence = switchFence
        }
      }
    }
    committedPickRef.current = syncPick(pickScope, null, picked)
  }, [
    activeAgent,
    activeOptimistic,
    behindPick,
    pickScope,
    picked,
    switchFence,
    scopeKey,
    stagedTargetSelection,
    stagedTargetSupported,
    staleForFence,
    watchesPick
  ])

  const effectivePicked = staleForFence ? undefined : picked
  const staged = behindPick ? undefined : stagedTargetSelection
  const current = useMemo(() => {
    const a = { activeAgent, picked: effectivePicked, activeOptimistic, stagedTargetSupported }
    return resolveHarnessSwitchCurrent({ ...a, stagedTargetSelection: staged })
  }, [activeAgent, effectivePicked, activeOptimistic, staged, stagedTargetSupported])
  const clearingPick = activeOptimistic?.clearingPick
  const hasPick = Boolean(current || clearingPick)
  const switchTo = useCallback(
    async (
      agent: string,
      options?: Readonly<Record<string, string>>,
      modelLabel?: string,
      confirmedHomeSwitch?: boolean
    ): Promise<boolean> => {
      if (unavailable) {
        return agent === activeAgent
      }
      const refuse = beginSwitch(agent, hasPick)
      if (!transportEnabled || !isAgentSessionProviderSwitchReleased()) {
        return refuse()
      }
      const previousPicked = readNativeChatComposerDraft(scopeKey).targetSelection
      const nextDraft =
        agent === activeAgent
          ? undefined
          : {
              agent,
              ...(options ? { options } : {}),
              ...(modelLabel ? { modelLabel } : {}),
              pickedOnHost: hostId,
              pickedFromAgent: activeAgent
            }
      if (nextDraft) {
        pickedAtFence.set(nextDraft, { watermark: pickWatermark, providerFence: switchFence })
      }
      const clearingOtherHost =
        !nextDraft && previousPicked && !readNativeChatComposerTargetSelection(scopeKey, hostId)
      if (!clearingOtherHost && !setNativeChatComposerTargetSelection(scopeKey, nextDraft)) {
        return refuse()
      }
      const remember = () => {
        if (agent !== activeAgent) {
          rememberChosenModel(target, agent, options, sessionId)
        }
      }
      if (!stagedTargetSupported) {
        remember()
        return true
      }
      const request = trackRequest(!nextDraft, pickWatermark)
      const p0 = { scopeKey, hostId, fromAgent: activeAgent, fromWatermark: pickWatermark }
      const pendingSwitch = { ...p0, anchor: {}, target: nextDraft ?? null, pending: true }
      const nextTargetSelection = nextDraft
        ? {
            ...sendableTargetSelection(nextDraft),
            ...(confirmedHomeSwitch && { confirmedHomeSwitch })
          }
        : null
      // Consecutive live choices can wait for the same clear. Only the latest applies.
      const sharedClear =
        !nextDraft && !previousPicked && clearingPick?.fence === fence ? clearingPick : undefined
      const result =
        sharedClear?.result ??
        setStructuredSessionStagedTarget({
          target,
          sessionId,
          fence,
          targetSelection: nextTargetSelection
        })
      const previous = previousPicked ?? clearingPick?.previous
      setOptimistic(
        !nextDraft && hasPick
          ? { ...pendingSwitch, clearingPick: { previous, fence, result } }
          : pendingSwitch
      )
      const failure = await result
      const latest = request.isLatest()
      // A rejected pick can still own the draft after navigation. An empty draft has no such identity.
      if (failure && (latest || nextDraft)) {
        discardPick(scopeKey, nextDraft, previous)
      } else if (!failure && !nextDraft && !clearingOtherHost) {
        confirmClear(scopeKey, hostId, previous)
      }
      if (!latest) {
        // A new agent pick supersedes the stage, but only a newer clear replaces the live options.
        return !failure && request.isLastClear()
      }
      if (failure) {
        setOptimistic(null)
        return refuse(failure)
      }
      remember()
      const hostNow = latestHostStagedRef.current
      setOptimistic(
        hostNow !== undefined &&
          structuredTargetSelectionsEqual(hostNow ?? undefined, nextTargetSelection ?? undefined)
          ? null
          : {
              ...pendingSwitch,
              pending: false,
              settledHostBaseline: hostNow ?? null
            }
      )
      return true
    },
    [
      activeAgent,
      beginSwitch,
      clearingPick,
      fence,
      hasPick,
      hostId,
      pickWatermark,
      switchFence,
      trackRequest,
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
    const sendReleased = transportEnabled && released
    return {
      activeAgent,
      pendingSwitch: current
        ? {
            ...pickedSwitchSummary(current),
            ...(current.changedBy?.via ? { changedVia: current.changedBy.via } : {})
          }
        : null,
      queuedSwitch: queuedSwitchAgent ? { agent: queuedSwitchAgent } : null,
      selectedAgent: current?.agent ?? activeAgent,
      clearingPick: Boolean(clearingPick),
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
    clearingPick,
    current,
    queuedSwitchAgent,
    target,
    worktreeId,
    switchTo,
    transportEnabled,
    hidePendingSwitchNotice
  ])
}
