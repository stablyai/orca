import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  structuredTargetSelectionsEqual,
  type AgentSessionChangeSurface,
  type StructuredAgentSessionStagedTargetSelection
} from '../../../../../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import {
  harnessSwitchPickFields,
  resolveHarnessSwitchCurrent,
  setStructuredSessionStagedTarget,
  type OptimisticHarnessSwitchState
} from './native-chat-harness-switch-rpc'
import type { BotRef } from '@/lib/bot-hosts'
import { useNativeChatBotAgentSwitch } from './use-native-chat-bot-agent-switch'
import {
  useNativeChatHarnessSwitchHost,
  type NativeChatHarnessSwitchUnavailable
} from './use-native-chat-harness-switch-host'
import { useClearStaleHarnessPick } from './use-native-chat-stale-harness-pick'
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
import {
  queuedAgentSwitch,
  type QueuedMessageCard
} from '../../../../../../../shared/agent-session/view/structured-agent-session-queued-cards'

export type {
  NativeChatHarnessSwitchUnavailable,
  NativeChatHarnessSwitchUnavailableReason
} from './use-native-chat-harness-switch-host'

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
    modelLabel?: string
  ) => Promise<boolean>
  /** What each send carries while switching is released: the pick, or the chat's own agent. */
  targetSelection?: StructuredAgentSessionTargetSelection
  /** Set only while the pick names another agent than the chat runs. */
  pickedTargetSelection?: StructuredAgentSessionTargetSelection
  targetModelLabel?: string
  /** True when this session is a bot chat whose UI switcher is enabled ahead of general release. */
  allowProviderSwitch?: boolean
  /** Why another agent can't be picked here; absent when it can. */
  unavailable?: NativeChatHarnessSwitchUnavailable
  /** Suppress pre-work switch banners/tooltips when no turn has started yet. */
  hidePendingSwitchNotice?: boolean
}

export function useNativeChatHarnessSwitch(args: {
  sessionId: string
  target: RuntimeClientTarget
  activeAgent: string
  fence?: number | null
  stagedTargetSelection?: StructuredAgentSessionStagedTargetSelection | null
  worktreeId?: string
  transportEnabled: boolean
  /** Bot owning this chat; when idle, switches apply immediately via `bots.chat.setAgent`. */
  bot?: BotRef | null
  /** True for bot chats so the agent switcher is enabled even when global switch release is off. */
  allowProviderSwitch?: boolean
  /** A turn is running: a pick then waits for the queue to carry it instead of switching at once. */
  turnRunning?: boolean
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
    bot,
    allowProviderSwitch,
    turnRunning,
    hidePendingSwitchNotice,
    queuedCards
  } = args
  const { switchAllowed, supported, stagedTargetSupported, unavailable, botSwitchSupported } =
    useNativeChatHarnessSwitchHost(target, allowProviderSwitch)
  // Why the draft: the pick must outlive remounts and restarts until a send carries it.
  const scopeKey = structuredAgentSessionDraftScopeKey(sessionId)
  // Unreleased or unsupported, nothing reads a pick, so typing never wakes this hook.
  const watchesPick = supported && switchAllowed
  const subscribe = useCallback(
    (listener: () => void) =>
      watchesPick ? subscribeToNativeChatComposerDraft(scopeKey, listener) : () => {},
    [scopeKey, watchesPick]
  )
  const { applyingAgent, isApplying, applyNow } = useNativeChatBotAgentSwitch({
    // An older paired host lacks bots.chat.setAgent: its bot chat stages the pick instead.
    bot: botSwitchSupported ? bot : null,
    sessionId,
    scopeKey,
    turnRunning
  })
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

  useClearStaleHarnessPick({
    switchAllowed,
    watchesPick,
    picked,
    activeAgent,
    activeOptimistic,
    scopeKey,
    stagedTargetSelection,
    stagedTargetSupported
  })

  const switchTo = useCallback(
    async (
      agent: string,
      options?: Readonly<Record<string, string>>,
      modelLabel?: string
    ): Promise<boolean> => {
      if (unavailable) {
        return agent === activeAgent
      }
      // An applying bot switch would race a second pick, so it waits for that one to settle.
      if (!transportEnabled || !switchAllowed || isApplying()) {
        return false
      }
      const callScope = scopeKey
      const botSwitch = applyNow(agent, activeAgent, options)
      if (botSwitch !== 'skipped') {
        const outcome = await botSwitch
        // Another chat is shown now: a refused switch must not stage this chat's pick there.
        if (outcome === 'applied' || activeScopeRef.current !== callScope) {
          return outcome === 'applied'
        }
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
      applyNow,
      fence,
      isApplying,
      scopeKey,
      sessionId,
      stagedTargetSupported,
      switchAllowed,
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
      picked,
      activeOptimistic,
      stagedTargetSelection,
      stagedTargetSupported
    })
    return {
      activeAgent,
      queuedSwitch: queuedSwitchAgent ? { agent: queuedSwitchAgent } : null,
      selectedAgent: applyingAgent ?? current?.agent ?? activeAgent,
      switching: applyingAgent !== null,
      target,
      ...(worktreeId ? { worktreeId } : {}),
      switchTo,
      ...(allowProviderSwitch ? { allowProviderSwitch: true } : {}),
      ...harnessSwitchPickFields({
        activeAgent,
        current,
        sendReleased: transportEnabled && switchAllowed
      }),
      ...(hidePendingSwitchNotice ? { hidePendingSwitchNotice: true } : {})
    }
  }, [
    unavailable,
    supported,
    applyingAgent,
    activeAgent,
    allowProviderSwitch,
    picked,
    activeOptimistic,
    stagedTargetSelection,
    stagedTargetSupported,
    queuedSwitchAgent,
    target,
    worktreeId,
    switchAllowed,
    switchTo,
    transportEnabled,
    hidePendingSwitchNotice
  ])
}
