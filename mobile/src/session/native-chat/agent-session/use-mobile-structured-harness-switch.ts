import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { AgentSessionTargetSelectionResult } from '../../../../../src/shared/agent-session/agent-session-wire'
import { isAgentSessionProviderSwitchReleased } from '../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { structuredTargetSelectionsEqual } from '../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionTargetSelection as TargetSelection } from '../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  queuedAgentSwitch,
  type QueuedMessageCard
} from '../../../../../src/shared/agent-session/view/structured-agent-session-queued-cards'
import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  useMobileNativeChatDraftInputs
} from '../composer/drafts/mobile-native-chat-draft-inputs'
import type { MobileNativeChatSavedTargetSelection as SavedTarget } from '../composer/drafts/mobile-native-chat-saved-drafts'
import { mobileHarnessSwitchUnavailableReason } from './mobile-structured-agent-session-host-support'
import type {
  MobileStructuredAgentSessionArgs,
  MobileStructuredHarnessSwitch,
  MobileStructuredHarnessSwitchPending
} from './mobile-structured-agent-session-contract'
import type { MobileStructuredAgentMutate } from './use-mobile-structured-agent-mutation'

export type { MobileStructuredHarnessSwitch, MobileStructuredHarnessSwitchPending }

type Opt = {
  scopeKey: string
  fromAgent: string
  target: SavedTarget | null
  pending: boolean
  baseline?: TargetSelection | null
}
const setDraftTarget = (key: string, targetSelection: SavedTarget | undefined): boolean => {
  const dest = mobileNativeChatDraftDestination(key)
  return dest.active
    ? (updateMobileNativeChatDraftInputs(dest, (cur) => ({ ...cur, targetSelection })), true)
    : false
}
const toWire = (p: SavedTarget): TargetSelection => ({
  agent: p.agent,
  ...(p.options && { options: p.options }),
  ...(p.permissionMode && { permissionMode: p.permissionMode })
})
const toDraft = (t: TargetSelection, from: string, modelLabel?: string): SavedTarget | undefined =>
  t.agent === from
    ? undefined
    : {
        agent: t.agent,
        pickedFromAgent: from,
        ...(t.options && { options: t.options }),
        ...(t.permissionMode && { permissionMode: t.permissionMode }),
        ...(modelLabel && { modelLabel })
      }
const sameModel = (a?: TargetSelection, b?: TargetSelection) =>
  a?.agent === b?.agent && a?.options?.model === b?.options?.model

export function useMobileStructuredHarnessSwitch(
  args: Pick<
    MobileStructuredAgentSessionArgs,
    | 'sessionId'
    | 'composerScopeKey'
    | 'enabled'
    | 'connected'
    | 'hostSupport'
    | 'hostAppVersion'
    | 'clientAppVersion'
  > & {
    sessionKey: string
    activeAgent: string | null
    stagedTargetSelection: TargetSelection | null | undefined
    queuedCards?: readonly QueuedMessageCard[]
    mutate: MobileStructuredAgentMutate
  }
): MobileStructuredHarnessSwitch {
  const { sessionKey, sessionId, activeAgent, enabled, connected, hostSupport } = args
  const { stagedTargetSelection: hostStaged, queuedCards } = args
  const released = isAgentSessionProviderSwitchReleased()
  const switchProvider = released && enabled && connected && hostSupport?.switchProvider === true
  const stagedSupported = switchProvider && hostSupport?.stagedTargetSelection === true
  const unavailableReason = mobileHarnessSwitchUnavailableReason(args)
  const draftKey = args.composerScopeKey ?? (sessionId ? `structured-target:${sessionKey}` : null)
  const watchesDraft = released && enabled && draftKey !== null
  const picked = useMobileNativeChatDraftInputs(watchesDraft ? draftKey : null, 'targetSelection')
  const [optimistic, setOptimistic] = useState<Opt | null>(null)
  const seqRef = useRef(0)
  const lastHostRef = useRef<{ scope: string; target: SavedTarget } | null>(null)
  const live = { args, draftKey, switchProvider, stagedSupported, unavailableReason }
  const liveRef = useRef(live)
  const saveHost = (scope: string, target: SavedTarget | undefined) => {
    lastHostRef.current = target
      ? { scope, target }
      : lastHostRef.current?.scope === scope
        ? null
        : lastHostRef.current
  }
  useLayoutEffect(() => {
    liveRef.current = live
    if (hostStaged !== undefined) {
      const prev = lastHostRef.current
      const lbl =
        prev?.scope === sessionKey && sameModel(prev.target, hostStaged ?? undefined)
          ? prev.target.modelLabel
          : undefined
      saveHost(
        sessionKey,
        hostStaged && activeAgent ? toDraft(hostStaged, activeAgent, lbl) : undefined
      )
    }
  })

  useEffect(() => {
    seqRef.current += 1
    return () => void (seqRef.current += 1)
  }, [sessionKey])

  const optValid =
    optimistic?.scopeKey === sessionKey &&
    optimistic.fromAgent === activeAgent &&
    (optimistic.pending ||
      structuredTargetSelectionsEqual(hostStaged ?? undefined, optimistic.baseline ?? undefined))
  if (optimistic !== null && !optValid) {
    setOptimistic(null)
  }
  const activeOpt = optValid ? optimistic : null

  useEffect(() => {
    if (!watchesDraft || !draftKey || !picked) {
      return
    }
    const stale =
      activeAgent !== null &&
      (picked.agent === activeAgent || picked.pickedFromAgent !== activeAgent)
    if (
      (stale || (stagedSupported && hostStaged !== undefined && !activeOpt)) &&
      readMobileNativeChatDraftInputs(draftKey).targetSelection === picked
    ) {
      setDraftTarget(draftKey, undefined)
    }
  }, [activeAgent, activeOpt, draftKey, hostStaged, picked, stagedSupported, watchesDraft])

  const switchTo = useCallback(
    async (
      agent: string,
      options?: Readonly<Record<string, string>>,
      modelLabel?: string,
      permissionMode?: string
    ): Promise<boolean> => {
      const cur = liveRef.current
      const { activeAgent: from, sessionId: sid, sessionKey: scope, mutate } = cur.args
      if (!from || !sid || !cur.switchProvider) {
        return agent === from && cur.unavailableReason !== null
      }
      const req: TargetSelection = {
        agent,
        ...(options && { options }),
        ...(permissionMode && { permissionMode })
      }
      const next = toDraft(req, from, modelLabel)
      if (!cur.stagedSupported) {
        return cur.draftKey ? setDraftTarget(cur.draftKey, next) : false
      }
      const seq = ++seqRef.current
      setOptimistic({ scopeKey: scope, fromAgent: from, target: next ?? null, pending: true })
      const res = await mutate<AgentSessionTargetSelectionResult>(
        'agentSession.setTargetSelection',
        'agentSession.setTargetSelection',
        { targetSelection: next ? toWire(next) : null },
        () => seqRef.current === seq && liveRef.current.args.sessionKey === scope
      )
      if (seqRef.current !== seq || liveRef.current.args.sessionKey !== scope) {
        return res.status === 'accepted'
      }
      if (res.status !== 'accepted') {
        setOptimistic(null)
        return false
      }
      const acc = res.value?.stagedTargetSelection ?? null
      const accDraft = acc
        ? (toDraft(acc, from, sameModel(acc, req) ? modelLabel : undefined) ?? null)
        : null
      saveHost(scope, accDraft ?? undefined)
      const hostNow = liveRef.current.args.stagedTargetSelection
      setOptimistic(
        hostNow !== undefined &&
          structuredTargetSelectionsEqual(hostNow ?? undefined, acc ?? undefined)
          ? null
          : {
              scopeKey: scope,
              fromAgent: from,
              target: accDraft,
              pending: false,
              baseline: hostNow ?? null
            }
      )
      return true
    },
    []
  )

  const cancelSwitch = useCallback(
    async () =>
      liveRef.current.args.activeAgent ? switchTo(liveRef.current.args.activeAgent) : false,
    [switchTo]
  )
  const queuedSwitchAgent = queuedCards ? (queuedAgentSwitch(queuedCards)?.agent ?? null) : null

  return useMemo(() => {
    const savedHost =
      lastHostRef.current?.scope === sessionKey ? lastHostRef.current.target : undefined
    const validDraft =
      activeAgent && picked?.agent !== activeAgent && picked?.pickedFromAgent === activeAgent
        ? picked
        : undefined
    const hostDraft =
      hostStaged && activeAgent
        ? toDraft(
            hostStaged,
            activeAgent,
            sameModel(savedHost, hostStaged) ? savedHost?.modelLabel : undefined
          )
        : undefined
    const cur = !activeAgent
      ? undefined
      : switchProvider
        ? activeOpt
          ? (activeOpt.target ?? undefined)
          : stagedSupported && hostStaged !== undefined
            ? hostDraft
            : validDraft
        : released && enabled && !connected
          ? (savedHost ?? validDraft)
          : undefined
    const hostKnown = !stagedSupported || hostStaged !== undefined || activeOpt !== null
    const o = cur?.options
    return {
      activeAgent,
      pendingSwitch: cur
        ? {
            agent: cur.agent,
            ...(o?.model && { model: o.model }),
            ...(o?.effort && { effort: o.effort }),
            ...(o?.fastMode && { fastMode: o.fastMode }),
            ...(o?.serviceTier && { serviceTier: o.serviceTier }),
            ...(cur.modelLabel && { modelLabel: cur.modelLabel })
          }
        : null,
      queuedSwitchAgent,
      selectedAgent: cur?.agent ?? activeAgent,
      switching: switchProvider && activeOpt?.pending === true,
      ...(switchProvider &&
        activeAgent &&
        hostKnown && { targetSelection: cur ? toWire(cur) : { agent: activeAgent } }),
      ...(cur && {
        pickedTargetSelection: toWire(cur),
        ...(cur.modelLabel && { targetModelLabel: cur.modelLabel })
      }),
      unavailableReason: switchProvider && activeAgent ? null : unavailableReason,
      switchTo,
      cancelSwitch
    }
  }, [
    activeAgent,
    activeOpt,
    cancelSwitch,
    connected,
    enabled,
    hostStaged,
    picked,
    queuedSwitchAgent,
    released,
    sessionKey,
    stagedSupported,
    switchProvider,
    switchTo,
    unavailableReason
  ])
}
