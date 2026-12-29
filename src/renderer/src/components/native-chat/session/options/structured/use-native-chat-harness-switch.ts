import { toast } from 'sonner'
import type { AgentSessionWriteFailure } from '#shared/agent-session/failures/agent-session-write-failure'
import {
  agentSessionWriteFailureText,
  agentSessionWriteNoticeText
} from '@/lib/agent-session/failure-text/agent-session-write-notice-text'
import { agentSessionWriteNoticeParts } from '#shared/agent-session/failures/agent-session-refusal-notice'
import { translate } from '@/i18n/i18n'
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import {
  structuredAgentSessionHostKey,
  useStructuredAgentSessionHostCapabilityState
} from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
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
  /** A failed pick remains readable while the picker stays open for a retry. */
  switchFailure?: string
  /** Inline feedback owns failures while the picker is mounted. */
  setPickerOpen?: (open: boolean) => void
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
  targetModelLabel?: string
  /** Why another agent can't be picked here; absent when it can. */
  unavailable?: NativeChatHarnessSwitchUnavailable
  /** Suppress pre-work switch banners/tooltips when no turn has started yet. */
  hidePendingSwitchNotice?: boolean
}

type HarnessPickFailure = {
  scopeKey: string
  hostKey: string
  fromAgent: string
  message: string
}

function harnessPickFailureText(failure: AgentSessionWriteFailure, clearing: boolean): string {
  if (!clearing) {
    return agentSessionWriteFailureText(failure, 'option')
  }
  const parts = agentSessionWriteNoticeParts(failure, 'command')
  if (parts.includes('outcomeUnknown')) {
    return translate(
      'components.native-chat.harnessSwitch.clearUnconfirmed',
      "Orca couldn't confirm the pending agent switch was cleared. Check the chat."
    )
  }
  const notCleared = {
    text: translate(
      'components.native-chat.harnessSwitch.clearFailed',
      "The pending agent switch wasn't cleared."
    )
  }
  return agentSessionWriteNoticeText(
    parts.includes('notDoneCommand')
      ? parts.map((part) => (part === 'notDoneCommand' ? notCleared : part))
      : [...parts, notCleared]
  )
}

function useHarnessPickFailure(scopeKey: string, hostKey: string, activeAgent: string) {
  const [pickFailure, setPickFailure] = useState<HarnessPickFailure | null>(null)
  const switchFailure =
    pickFailure?.scopeKey === scopeKey &&
    pickFailure.hostKey === hostKey &&
    pickFailure.fromAgent === activeAgent
      ? pickFailure.message
      : undefined
  if (pickFailure !== null && switchFailure === undefined) {
    setPickFailure(null)
  }
  const mounted = useRef(true)
  useLayoutEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  const pickerOpen = useRef(false)
  const setPickerOpen = useCallback((open: boolean) => {
    pickerOpen.current = open
  }, [])
  const clearFailure = useCallback(() => setPickFailure(null), [])
  const reportFailure = useCallback(
    (failure: AgentSessionWriteFailure, clearing: boolean) => {
      // The draft can outlive its pane, but the pane's feedback cannot.
      if (!mounted.current) {
        return
      }
      const message = harnessPickFailureText(failure, clearing)
      setPickFailure({ scopeKey, hostKey, fromAgent: activeAgent, message })
      if (!pickerOpen.current) {
        toast.error(message)
      }
    },
    [scopeKey, hostKey, activeAgent]
  )
  return { switchFailure, setPickerOpen, clearFailure, reportFailure }
}

function useCurrentHarnessOptimistic(args: {
  optimistic: OptimisticHarnessSwitchState | null
  clearOptimistic: () => void
  picked: NonNullable<OptimisticHarnessSwitchState['target']> | undefined
  scopeKey: string
  hostKey: string
  activeAgent: string
  stagedTargetSelection: StructuredAgentSessionStagedTargetSelection | null | undefined
}) {
  const {
    optimistic,
    clearOptimistic,
    picked,
    scopeKey,
    hostKey,
    activeAgent,
    stagedTargetSelection
  } = args
  const retiredHostPick =
    optimistic !== null &&
    optimistic.scopeKey === scopeKey &&
    optimistic.hostKey !== hostKey &&
    optimistic.target !== null &&
    optimistic.target === picked
      ? optimistic
      : null
  useLayoutEffect(() => {
    // A retained pane can change hosts without changing its conversation draft key.
    if (
      retiredHostPick &&
      readNativeChatComposerDraft(scopeKey).targetSelection === retiredHostPick.target
    ) {
      setNativeChatComposerTargetSelection(scopeKey, undefined)
    }
  }, [retiredHostPick, scopeKey])
  const optimisticValid =
    optimistic !== null &&
    optimistic.scopeKey === scopeKey &&
    optimistic.hostKey === hostKey &&
    optimistic.fromAgent === activeAgent &&
    (optimistic.pending ||
      structuredTargetSelectionsEqual(
        stagedTargetSelection ?? undefined,
        optimistic.settledHostBaseline ?? undefined
      ))
  // Retire the owned draft first; its store publication triggers the final reset.
  if (optimistic !== null && !optimisticValid && !retiredHostPick) {
    clearOptimistic()
  }
  return {
    activeOptimistic: optimisticValid ? optimistic : null,
    visiblePicked: retiredHostPick ? undefined : picked
  }
}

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
  const hostKey = structuredAgentSessionHostKey(target)
  const [optimistic, setOptimistic] = useState<OptimisticHarnessSwitchState | null>(null)
  // Keep watching until a retained optimistic pick is retired, even on an unavailable host.
  const watchesPick = supported && released
  const watchesTarget = watchesPick || optimistic !== null
  const subscribe = useCallback(
    (listener: () => void) =>
      watchesTarget ? subscribeToNativeChatComposerDraft(scopeKey, listener) : () => {},
    [scopeKey, watchesTarget]
  )
  const picked = useSyncExternalStore(subscribe, () =>
    watchesTarget ? readNativeChatComposerDraft(scopeKey).targetSelection : undefined
  )
  const { switchFailure, setPickerOpen, clearFailure, reportFailure } = useHarnessPickFailure(
    scopeKey,
    hostKey,
    activeAgent
  )
  const requestSeqRef = useRef(0)
  const activeScopeRef = useRef(scopeKey)
  const latestHostStagedRef = useRef(stagedTargetSelection)
  useLayoutEffect(() => {
    activeScopeRef.current = scopeKey
    requestSeqRef.current += 1
  }, [scopeKey, hostKey, activeAgent])
  useEffect(() => {
    latestHostStagedRef.current = stagedTargetSelection
  }, [stagedTargetSelection])
  const { activeOptimistic, visiblePicked } = useCurrentHarnessOptimistic({
    optimistic,
    clearOptimistic: () => setOptimistic(null),
    picked,
    scopeKey,
    hostKey,
    activeAgent,
    stagedTargetSelection
  })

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
      modelLabel?: string,
      confirmedHomeSwitch?: boolean
    ): Promise<boolean> => {
      if (unavailable) {
        return agent === activeAgent
      }
      if (!transportEnabled || !isAgentSessionProviderSwitchReleased()) {
        return false
      }
      clearFailure()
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
        reportFailure({ kind: 'failed' }, agent === activeAgent)
        return false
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
      const seq = ++requestSeqRef.current
      const callScope = scopeKey
      setOptimistic({
        scopeKey: callScope,
        hostKey,
        fromAgent: activeAgent,
        target: nextDraft ?? null,
        pending: true
      })
      const nextTargetSelection =
        agent === activeAgent
          ? null
          : {
              agent,
              ...(options && { options }),
              ...(confirmedHomeSwitch && { confirmedHomeSwitch })
            }
      const result = await setStructuredSessionStagedTarget({
        target,
        sessionId,
        fence,
        targetSelection: nextTargetSelection
      })
      if (requestSeqRef.current !== seq || activeScopeRef.current !== callScope) {
        return result.ok
      }
      if (!result.ok) {
        setOptimistic(null)
        setNativeChatComposerTargetSelection(callScope, previousPicked)
        reportFailure(result.failure, agent === activeAgent)
        return false
      }
      remember()
      const hostNow = latestHostStagedRef.current
      setOptimistic(
        hostNow !== undefined &&
          structuredTargetSelectionsEqual(hostNow ?? undefined, nextTargetSelection ?? undefined)
          ? null
          : {
              scopeKey: callScope,
              hostKey,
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
      clearFailure,
      reportFailure,
      fence,
      hostKey,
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
    const current = resolveHarnessSwitchCurrent({
      activeAgent,
      picked: visiblePicked,
      activeOptimistic,
      stagedTargetSelection,
      stagedTargetSupported
    })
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
      switching: false,
      ...(switchFailure ? { switchFailure } : {}),
      setPickerOpen,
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
    visiblePicked,
    activeOptimistic,
    stagedTargetSelection,
    stagedTargetSupported,
    queuedSwitchAgent,
    target,
    worktreeId,
    switchTo,
    switchFailure,
    setPickerOpen,
    transportEnabled,
    hidePendingSwitchNotice
  ])
}
