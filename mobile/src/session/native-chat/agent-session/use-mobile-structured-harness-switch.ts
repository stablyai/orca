import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { AgentSessionTargetSelectionResult } from '../../../../../src/shared/agent-session/agent-session-wire'
import { isAgentSessionProviderSwitchReleased } from '../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import { structuredTargetSelectionsEqual } from '../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionTargetSelection as TargetSelection } from '../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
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
  MobileStructuredHarnessSwitch
} from './mobile-structured-agent-session-contract'
import type { MobileStructuredAgentMutate } from './use-mobile-structured-agent-mutation'

type Opt = {
  scopeKey: string
  fromAgent: string
  target: SavedTarget | null
  pending: boolean
  baseline?: TargetSelection | null
}
const setDraftTarget = (key: string, targetSelection: SavedTarget | undefined): boolean => {
  const dest = mobileNativeChatDraftDestination(key)
  if (!dest.active) {
    return false
  }
  updateMobileNativeChatDraftInputs(dest, (cur) => ({
    ...cur,
    targetSelection,
    targetSelectionTouched: true
  }))
  return true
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
    mutate: MobileStructuredAgentMutate
  }
): MobileStructuredHarnessSwitch {
  const { sessionKey, activeAgent, enabled, connected, hostSupport } = args
  const hostStaged = args.stagedTargetSelection
  const released = isAgentSessionProviderSwitchReleased()
  const switchProvider = released && enabled && connected && hostSupport?.switchProvider === true
  const stagedSupported = switchProvider && hostSupport?.stagedTargetSelection === true
  const unavailableReason = mobileHarnessSwitchUnavailableReason(args)
  const draftKey =
    args.composerScopeKey ?? (args.sessionId ? `structured-target:${sessionKey}` : null)
  const watchesDraft = released && enabled && draftKey !== null
  const picked = useMobileNativeChatDraftInputs(watchesDraft ? draftKey : null, 'targetSelection')
  const [optimistic, setOptimistic] = useState<Opt | null>(null)
  const [hostRev, setHostRev] = useState(0)
  const seqRef = useRef(0)
  const lastHostRef = useRef<{ scope: string; target: SavedTarget } | null>(null)
  const live = { args, draftKey, switchProvider, stagedSupported, unavailableReason }
  const liveRef = useRef(live)
  void hostRev
  const savedHost =
    lastHostRef.current?.scope === sessionKey ? lastHostRef.current.target : undefined
  const hostLabel = sameModel(savedHost, hostStaged ?? undefined)
    ? savedHost?.modelLabel
    : undefined
  const hostDraft =
    hostStaged && activeAgent ? toDraft(hostStaged, activeAgent, hostLabel) : undefined
  useLayoutEffect(() => {
    liveRef.current = live
    if (hostStaged !== undefined) {
      lastHostRef.current = hostDraft
        ? { scope: sessionKey, target: hostDraft }
        : lastHostRef.current?.scope === sessionKey
          ? null
          : lastHostRef.current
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
    if (watchesDraft && draftKey && picked) {
      const stale =
        activeAgent !== null &&
        (picked.agent === activeAgent || picked.pickedFromAgent !== activeAgent)
      if (
        (stale || (stagedSupported && hostStaged !== undefined && !activeOpt)) &&
        readMobileNativeChatDraftInputs(draftKey).targetSelection === picked
      ) {
        setDraftTarget(draftKey, undefined)
      }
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
        if (agent !== from || !from) {
          return false
        }
        if (lastHostRef.current?.scope === scope) {
          lastHostRef.current = null
          setHostRev((n) => n + 1)
        }
        if (cur.draftKey) {
          setDraftTarget(cur.draftKey, undefined)
        }
        return true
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
      const m = 'agentSession.setTargetSelection'
      const res = await mutate<AgentSessionTargetSelectionResult>(
        m,
        m,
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
      lastHostRef.current = accDraft
        ? { scope, target: accDraft }
        : lastHostRef.current?.scope === scope
          ? null
          : lastHostRef.current
      const hostNow = liveRef.current.args.stagedTargetSelection
      const synced =
        hostNow !== undefined &&
        structuredTargetSelectionsEqual(hostNow ?? undefined, acc ?? undefined)
      setOptimistic(
        synced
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

  const validDraft =
    activeAgent && picked?.agent !== activeAgent && picked?.pickedFromAgent === activeAgent
      ? picked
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
    queuedSwitchAgent: null,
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
}
