import { isCodexFastId } from '../../../../../src/shared/agent-session/options/reconciliation/structured-agent-session-effective-tier'
import { readRuntimeStatusProbe } from '../../../transport/connection/runtime-status-probe'
import { AGENT_SESSION_ORDERED_CODEX_SPEED_CAPABILITY } from '../../../../../src/shared/native-chat/input/native-chat-session-options'
import type { CodexSwitchSpeed } from '../../../../../src/shared/native-chat/input/session-options/codex-chat-speed'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { recomputeOn } from '../../../hooks/recompute-on'
import { chosenModelOptionPicks } from '../../../../../src/shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { AgentSessionTargetSelectionResult } from '../../../../../src/shared/agent-session/agent-session-wire'
import { isAgentSessionProviderSwitchReleased } from '../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch-release'
import {
  harnessSwitchModelLabel,
  structuredTargetSelectionsEqual,
  type StructuredAgentSessionStagedTargetSelection as StagedTarget
} from '../../../../../src/shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionTargetSelection as TargetSelection } from '../../../../../src/shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  mobileNativeChatDraftDestination,
  readMobileNativeChatDraftInputs,
  updateMobileNativeChatDraftInputs,
  useMobileNativeChatDraftInputs
} from '../composer/drafts/mobile-native-chat-draft-inputs'
import type { MobileNativeChatSavedTargetSelection as SavedTarget } from '../composer/drafts/mobile-native-chat-saved-drafts'
import { persistMobileStructuredOptionPicks } from '../input/session-options/mobile-native-chat-session-option-persistence'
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
  return dest.active
    ? (updateMobileNativeChatDraftInputs(dest, (cur) => ({
        ...cur,
        targetSelection,
        targetSelectionTouched: true
      })),
      true)
    : false
}
const toWire = (p: TargetSelection): TargetSelection => ({
  agent: p.agent,
  ...(p.options && { options: p.options }),
  ...(p.permissionMode && { permissionMode: p.permissionMode })
})
const toDraft = (t: TargetSelection, from: string, modelLabel?: string): SavedTarget | undefined =>
  t.agent === from
    ? undefined
    : { ...toWire(t), pickedFromAgent: from, ...(modelLabel && { modelLabel }) }
const sameModel = (a?: TargetSelection, b?: TargetSelection) =>
  a?.agent === b?.agent && a?.options?.model === b?.options?.model

export function useMobileStructuredHarnessSwitch(
  args: Pick<
    MobileStructuredAgentSessionArgs,
    | 'client'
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
    stagedTargetSelection: StagedTarget | null | undefined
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
  const savedHost = recomputeOn([hostRev], () =>
    lastHostRef.current?.scope === sessionKey ? lastHostRef.current.target : undefined
  )
  // The host's label names what it staged; a matching local pick's label fills in for older hosts.
  const hostLabel =
    hostStaged?.modelLabel ??
    (sameModel(savedHost, hostStaged ?? undefined) ? savedHost?.modelLabel : undefined)
  const hostDraft =
    hostStaged && activeAgent ? toDraft(hostStaged, activeAgent, hostLabel) : undefined
  const saveHost = (s: string, t?: SavedTarget) => {
    lastHostRef.current = t
      ? { scope: s, target: t }
      : lastHostRef.current?.scope === s
        ? null
        : lastHostRef.current
  }
  useLayoutEffect(() => {
    liveRef.current = live
    if (hostStaged !== undefined) {
      saveHost(sessionKey, hostDraft)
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
      permissionMode?: string,
      speed?: CodexSwitchSpeed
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
      if (cur.stagedSupported && options?.seededSpeed && isCodexFastId(options.serviceTier)) {
        const caps = cur.args.client && readRuntimeStatusProbe(cur.args.client)?.capabilities
        if (!caps?.includes(AGENT_SESSION_ORDERED_CODEX_SPEED_CAPABILITY)) {
          options = { ...options, serviceTier: 'default' }
        }
      }
      const req: TargetSelection = {
        agent,
        ...(options && { options }),
        ...(permissionMode && { permissionMode })
      }
      const next = toDraft(req, from, modelLabel)
      const remember = () => {
        if (next) {
          const picks = [...chosenModelOptionPicks(options, speed)]
          void persistMobileStructuredOptionPicks({
            client: cur.args.client,
            agent,
            picks,
            sessionId: sid,
            speed
          })
        }
      }
      if (!cur.stagedSupported) {
        const saved = cur.draftKey ? setDraftTarget(cur.draftKey, next) : false
        if (saved) {
          remember()
        }
        return saved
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
      remember()
      const acc = res.value?.stagedTargetSelection ?? null
      const accDraft = acc
        ? (toDraft(acc, from, sameModel(acc, req) ? modelLabel : undefined) ?? null)
        : null
      saveHost(scope, accDraft ?? undefined)
      const hostNow = liveRef.current.args.stagedTargetSelection
      const synced =
        hostNow !== undefined &&
        structuredTargetSelectionsEqual(hostNow ?? undefined, acc ?? undefined)
      const nextOpt = {
        scopeKey: scope,
        fromAgent: from,
        target: accDraft,
        pending: false,
        baseline: hostNow ?? null
      }
      setOptimistic(synced ? null : nextOpt)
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
  const changedVia = cur && cur === hostDraft ? hostStaged?.changedBy?.via : undefined
  const targetModelLabel =
    cur?.modelLabel ?? (cur && o?.model ? harnessSwitchModelLabel(cur.agent, o.model) : undefined)
  return {
    activeAgent,
    pendingSwitch: cur
      ? {
          agent: cur.agent,
          ...(o?.model && { model: o.model }),
          ...(o?.effort && { effort: o.effort }),
          ...(o?.fastMode && { fastMode: o.fastMode }),
          ...(o?.serviceTier && { serviceTier: o.serviceTier }),
          ...(targetModelLabel && { modelLabel: targetModelLabel }),
          ...(changedVia && { changedVia })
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
      ...(targetModelLabel && { targetModelLabel }),
      ...(cur.modelLabel && { pickedModelLabel: cur.modelLabel })
    }),
    unavailableReason: switchProvider && activeAgent ? null : unavailableReason,
    switchTo,
    cancelSwitch
  }
}
