import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { AgentSessionTargetSelectionResult } from '../../../../../src/shared/agent-session/agent-session-wire'
import { isAgentSessionProviderSwitchReleased } from '../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { structuredTargetSelectionsEqual } from '../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionTargetSelection } from '../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  queuedAgentSwitch,
  type QueuedMessageCard
} from '../../../../../src/shared/agent-session/view/structured-agent-session-queued-cards'
import {
  readMobileNativeChatDraftTargetSelection,
  setMobileNativeChatDraftTargetSelection,
  subscribeToMobileNativeChatDraftTargets
} from '../composer/drafts/mobile-native-chat-draft-target'
import type { MobileNativeChatSavedTargetSelection } from '../composer/drafts/mobile-native-chat-saved-drafts'
import {
  mobileHarnessSwitchUnavailableReason,
  type StructuredAgentSessionHostSupport
} from './mobile-structured-agent-session-host-support'
import type {
  MobileStructuredHarnessSwitch,
  MobileStructuredHarnessSwitchPending
} from './mobile-structured-agent-session-contract'
import type { MobileStructuredAgentMutate } from './use-mobile-structured-agent-mutation'

export type { MobileStructuredHarnessSwitch, MobileStructuredHarnessSwitchPending }

type SavedTarget = MobileNativeChatSavedTargetSelection
type OptimisticState = {
  scopeKey: string
  fromAgent: string
  target: SavedTarget | null
  pending: boolean
  settledHostBaseline?: StructuredAgentSessionTargetSelection | null
}
type LabelState = { scopeKey: string; agent: string; model?: string; label: string }

const NO_SUB = (): (() => void) => () => {}
const toWire = (p: SavedTarget): StructuredAgentSessionTargetSelection => ({
  agent: p.agent,
  ...(p.options && { options: p.options })
})
const labelFor = (scopeKey: string, d: SavedTarget | null | undefined): LabelState | null =>
  d?.modelLabel ? { scopeKey, agent: d.agent, model: d.options?.model, label: d.modelLabel } : null
const buildDraft = (
  agent: string,
  activeAgent: string,
  options?: Readonly<Record<string, string>>,
  modelLabel?: string
): SavedTarget | undefined =>
  agent === activeAgent
    ? undefined
    : {
        agent,
        pickedFromAgent: activeAgent,
        ...(options && { options }),
        ...(modelLabel && { modelLabel })
      }
const pendingSummary = (p: SavedTarget): MobileStructuredHarnessSwitchPending => ({
  agent: p.agent,
  ...(p.options?.model && { model: p.options.model }),
  ...(p.options?.effort && { effort: p.options.effort }),
  ...(p.options?.fastMode && { fastMode: p.options.fastMode }),
  ...(p.options?.serviceTier && { serviceTier: p.options.serviceTier }),
  ...(p.modelLabel && { modelLabel: p.modelLabel })
})

export function useMobileStructuredHarnessSwitch(args: {
  sessionKey: string
  sessionId: string | null
  draftScopeKey?: string | null
  activeAgent: string | null
  enabled: boolean
  connected: boolean
  hostSupport: StructuredAgentSessionHostSupport | null
  hostAppVersion?: string | null
  clientAppVersion?: string | null
  stagedTargetSelection: StructuredAgentSessionTargetSelection | null | undefined
  queuedCards?: readonly QueuedMessageCard[]
  mutate: MobileStructuredAgentMutate
}): MobileStructuredHarnessSwitch {
  const { sessionKey, sessionId, activeAgent, enabled, connected, hostSupport, mutate } = args
  const { stagedTargetSelection: hostStaged, queuedCards } = args
  const released = isAgentSessionProviderSwitchReleased()
  const switchProvider = released && enabled && connected && hostSupport?.switchProvider === true
  const stagedTargetSupported = switchProvider && hostSupport?.stagedTargetSelection === true
  const unavailableReason = mobileHarnessSwitchUnavailableReason(args)
  const draftKey = args.draftScopeKey ?? (sessionId ? `structured-target:${sessionKey}` : null)
  const watchesDraft = released && enabled && draftKey !== null
  const subscribeDraft = useCallback(
    (l: () => void) => (watchesDraft ? subscribeToMobileNativeChatDraftTargets(l) : NO_SUB()),
    [watchesDraft]
  )
  const picked = useSyncExternalStore(
    subscribeDraft,
    () =>
      watchesDraft && draftKey ? readMobileNativeChatDraftTargetSelection(draftKey) : undefined,
    () => undefined
  )
  const [optimistic, setOptimistic] = useState<OptimisticState | null>(null)
  const [stagedLabel, setStagedLabel] = useState<LabelState | null>(null)
  const seqRef = useRef(0)
  const scopeRef = useRef(sessionKey)
  const hostStagedRef = useRef(hostStaged)

  useEffect(() => {
    scopeRef.current = sessionKey
    seqRef.current += 1
  }, [sessionKey])
  useEffect(() => {
    hostStagedRef.current = hostStaged
  }, [hostStaged])

  const optimisticValid =
    optimistic?.scopeKey === sessionKey &&
    optimistic.fromAgent === activeAgent &&
    (optimistic.pending ||
      structuredTargetSelectionsEqual(
        hostStaged ?? undefined,
        optimistic.settledHostBaseline ?? undefined
      ))
  if (optimistic !== null && !optimisticValid) {
    setOptimistic(null)
  }
  const activeOptimistic = optimisticValid ? optimistic : null

  useEffect(() => {
    if (!watchesDraft || !draftKey || !picked) {
      return
    }
    const stale =
      activeAgent !== null &&
      (picked.agent === activeAgent || picked.pickedFromAgent !== activeAgent)
    const hostAuth = stagedTargetSupported && hostStaged !== undefined && !activeOptimistic
    if ((stale || hostAuth) && readMobileNativeChatDraftTargetSelection(draftKey) === picked) {
      setMobileNativeChatDraftTargetSelection(draftKey, undefined)
    }
  }, [
    activeAgent,
    activeOptimistic,
    draftKey,
    hostStaged,
    picked,
    stagedTargetSupported,
    watchesDraft
  ])

  const switchTo = useCallback(
    async (
      targetAgent: string,
      options?: Readonly<Record<string, string>>,
      modelLabel?: string
    ): Promise<boolean> => {
      if (!activeAgent || !sessionId || !switchProvider) {
        return targetAgent === activeAgent && unavailableReason !== null
      }
      const nextDraft = buildDraft(targetAgent, activeAgent, options, modelLabel)
      if (!stagedTargetSupported) {
        return draftKey ? setMobileNativeChatDraftTargetSelection(draftKey, nextDraft) : false
      }
      const seq = ++seqRef.current
      const callScope = sessionKey
      const prevLabel = stagedLabel
      setOptimistic({
        scopeKey: callScope,
        fromAgent: activeAgent,
        target: nextDraft ?? null,
        pending: true
      })
      setStagedLabel(labelFor(callScope, nextDraft))
      const result = await mutate<AgentSessionTargetSelectionResult>(
        'agentSession.setTargetSelection',
        'agentSession.setTargetSelection',
        { targetSelection: nextDraft ? toWire(nextDraft) : null },
        () => seqRef.current === seq && scopeRef.current === callScope
      )
      if (seqRef.current !== seq || scopeRef.current !== callScope) {
        return result.status === 'accepted'
      }
      if (result.status !== 'accepted') {
        setOptimistic(null)
        setStagedLabel(prevLabel)
        return false
      }
      const accepted = result.value?.stagedTargetSelection ?? null
      const keepLabel =
        modelLabel && accepted?.agent === targetAgent && accepted.options?.model === options?.model
          ? modelLabel
          : undefined
      const acceptedDraft = accepted
        ? (buildDraft(accepted.agent, activeAgent, accepted.options, keepLabel) ?? null)
        : null
      setStagedLabel(labelFor(callScope, acceptedDraft))
      const hostNow = hostStagedRef.current
      const settled =
        hostNow !== undefined &&
        structuredTargetSelectionsEqual(hostNow ?? undefined, accepted ?? undefined)
      setOptimistic(
        settled
          ? null
          : {
              scopeKey: callScope,
              fromAgent: activeAgent,
              target: acceptedDraft,
              pending: false,
              settledHostBaseline: hostNow ?? null
            }
      )
      return true
    },
    [args, draftKey, stagedLabel, stagedTargetSupported, switchProvider, unavailableReason]
  )

  const cancelSwitch = useCallback(
    async () => (activeAgent ? switchTo(activeAgent) : false),
    [activeAgent, switchTo]
  )
  const queuedSwitchAgent = queuedCards ? (queuedAgentSwitch(queuedCards)?.agent ?? null) : null
  const hostLabel =
    hostStaged &&
    stagedLabel?.scopeKey === sessionKey &&
    stagedLabel.agent === hostStaged.agent &&
    stagedLabel.model === hostStaged.options?.model
      ? stagedLabel.label
      : undefined
  const current: SavedTarget | undefined =
    !switchProvider || !activeAgent
      ? undefined
      : activeOptimistic
        ? (activeOptimistic.target ?? undefined)
        : stagedTargetSupported && hostStaged !== undefined
          ? hostStaged
            ? buildDraft(hostStaged.agent, activeAgent, hostStaged.options, hostLabel)
            : undefined
          : picked && picked.agent !== activeAgent && picked.pickedFromAgent === activeAgent
            ? picked
            : undefined
  return {
    activeAgent,
    pendingSwitch: current ? pendingSummary(current) : null,
    queuedSwitchAgent,
    selectedAgent: current?.agent ?? activeAgent,
    switching: switchProvider && activeOptimistic?.pending === true,
    ...(switchProvider &&
      activeAgent && { targetSelection: current ? toWire(current) : { agent: activeAgent } }),
    ...(current && {
      pickedTargetSelection: toWire(current),
      ...(current.modelLabel && { targetModelLabel: current.modelLabel })
    }),
    unavailableReason: switchProvider && activeAgent ? null : unavailableReason,
    switchTo,
    cancelSwitch
  }
}
