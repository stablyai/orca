import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { useNativeChatViewGuard } from '../pane/ownership/native-chat-view-memory'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { antigravityChatAuthMethodLabel } from '@/components/provider-accounts/AntigravityChatAuthMethodItems'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { getStructuredAgentSessionStatusFeed } from '@/runtime/native-chat/status/structured-agent-session-status-feed'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import { useNow } from '@/lib/window-activity/use-now'
import { AGENT_SESSION_USAGE_LIMIT_AUTO_CONTINUE_RUNTIME_CAPABILITY } from '#shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import {
  isNativeChatUsageLimitCutSchedulable,
  type NativeChatUsageLimitCut
} from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import {
  nativeChatUsageLimitAutoContinueKind,
  nativeChatUsageLimitAutoContinueUnavailable,
  usageLimitContinueAtForCut,
  usageLimitLimitedAccountForCut,
  usageLimitLimitedAccountMethodForCut,
  usageLimitContinueResetForCut,
  usageLimitAutoStateForCut,
  usageLimitPickForTurn,
  usageLimitSwitchResetAtForCut
} from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-auto-continue'
import type { NativeChatUsageLimitAutoContinueState } from './native-chat-usage-limit-auto-continue-setting'

const invalidatedByClock = (): (() => void) => () => {}

export function useNativeChatUsageLimitAutoContinue(
  target: RuntimeClientTarget,
  sessionId: string,
  cut: NativeChatUsageLimitCut | null
): {
  auto: NativeChatUsageLimitAutoContinueState | null
  /** The host can't auto-continue this chat by this machine's setting: it lacks the feature, or
   *  it's another machine whose own setting is off. */
  unavailable: boolean
  /** When the host lets Continue apply: earlier than the cut's reset once the chat moved accounts. */
  continueAt: number | undefined
  /** The account the chat moved to, out of quota itself until `continueAt`. */
  limitedAccount: string | undefined
  /** The person picked an account with no known room: Continue tries it now. */
  pick: { account?: string; spent?: boolean } | null
  /** This cut's turn while another saved account may take it over (display only). */
  switchHold: boolean
} {
  const capability = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_USAGE_LIMIT_AUTO_CONTINUE_RUNTIME_CAPABILITY
  )
  const t = useTranslate()
  const feed = useMemo(() => getStructuredAgentSessionStatusFeed(target), [target])
  const turnItemId = cut?.turnItemId
  const limited = turnItemId !== undefined
  // An unknown reset still gets one once the chat moves accounts, so every cut listens.
  useEffect(
    () => (capability === 'supported' && limited ? feed.activate() : undefined),
    [capability, limited, feed]
  )
  const subscribe = useCallback(
    (listener: () => void) => feed.subscribeSession(sessionId, listener),
    [feed, sessionId]
  )
  const resetsAt = useSyncExternalStore(subscribe, () =>
    usageLimitContinueResetForCut(feed.getSnapshot().get(sessionId)?.usageLimitContinue, cut)
  )
  // Select one primitive: every status event replaces the summary, and the notice rows read this.
  const readCutState = useCallback(
    () =>
      turnItemId === undefined
        ? undefined
        : usageLimitAutoStateForCut(feed.getSnapshot().get(sessionId), { turnItemId, resetsAt }),
    [feed, sessionId, turnItemId, resetsAt]
  )
  const cutState = useSyncExternalStore(subscribe, readCutState)
  const continueAt = useSyncExternalStore(subscribe, () =>
    turnItemId === undefined
      ? undefined
      : usageLimitContinueAtForCut(feed.getSnapshot().get(sessionId)?.usageLimitContinue, {
          turnItemId,
          resetsAt
        })
  )
  const limitedAccount = useSyncExternalStore(subscribe, () =>
    turnItemId === undefined
      ? undefined
      : usageLimitLimitedAccountForCut(feed.getSnapshot().get(sessionId)?.usageLimitContinue, {
          turnItemId,
          resetsAt
        })
  )
  const limitedAccountMethod = useSyncExternalStore(subscribe, () =>
    turnItemId === undefined
      ? undefined
      : usageLimitLimitedAccountMethodForCut(
          feed.getSnapshot().get(sessionId)?.usageLimitContinue,
          { turnItemId, resetsAt }
        )
  )
  const switchResetAt = useSyncExternalStore(subscribe, () =>
    turnItemId === undefined
      ? undefined
      : usageLimitSwitchResetAtForCut(feed.getSnapshot().get(sessionId)?.usageLimitContinue, {
          turnItemId,
          resetsAt
        })
  )
  const pick = useSyncExternalStore(subscribe, () =>
    turnItemId === undefined
      ? undefined
      : usageLimitPickForTurn(feed.getSnapshot().get(sessionId), turnItemId)
  )
  const switchHold = useSyncExternalStore(
    subscribe,
    () =>
      turnItemId !== undefined &&
      feed.getSnapshot().get(sessionId)?.usageLimitSwitch?.turnItemId === turnItemId
  )
  const turnEndedAt = cut?.turnEndedAt
  // The feed keeps an unchanged summary's object, but a rename or model change replaces it.
  const picked = pick !== undefined
  const pickedAccount =
    (pick?.accountMethod && antigravityChatAuthMethodLabel(pick.accountMethod, t)) || pick?.account
  const pickedSpent = pick?.spent === true
  // A cancelled pick names no try. It can go back to the first reset, or to the picked account's own
  // when that is later; with unreadable usage `continueAt` is only the time of the pick.
  const pickedWaitAt =
    resetsAt === undefined ? undefined : Math.max(resetsAt, continueAt ?? resetsAt)
  const autoAt = picked ? (pick?.autoAt ?? pickedWaitAt) : continueAt
  // A row on screen when its cut ages out hides the automatic line; the host alone decides sends.
  // The shared minute clock only re-renders; fresh wall time decides, read on every render.
  const schedulable = useSyncExternalStore(
    invalidatedByClock,
    () =>
      turnItemId !== undefined &&
      isNativeChatUsageLimitCutSchedulable(
        { turnItemId, resetsAt: autoAt, turnEndedAt },
        Date.now()
      )
  )
  useNow(60_000, capability === 'supported' && cutState !== undefined && schedulable)
  // Kept with the chat tab: a view released mid-cancel returns still cancelling.
  const [cancelling, setCancelling] = useNativeChatViewGuard('usage-auto-continue-cancel', false)
  const [resuming, setResuming] = useNativeChatViewGuard('usage-auto-continue-resume', false)
  const cancel = useCallback(() => {
    // Read the feed now: the schedule may have changed since this row last rendered.
    if (
      cancelling ||
      turnItemId === undefined ||
      resetsAt === undefined ||
      readCutState() !== 'scheduled'
    ) {
      return
    }
    setCancelling(true)
    void callStructuredAgentSession(target, 'agentSession.cancelUsageLimitContinue', {
      sessionId,
      turnItemId,
      resetsAt
    })
      .catch(() => {
        toast.error(
          translate(
            'components.native-chat.usageLimitAutoContinue.cancelFailed',
            "Couldn't cancel automatic continuation. Try again."
          )
        )
      })
      .finally(() => setCancelling(false))
  }, [cancelling, setCancelling, readCutState, target, sessionId, turnItemId, resetsAt])
  const resume = useCallback(() => {
    const state = readCutState()
    if (resuming || !turnItemId || resetsAt === undefined || !state || state === 'failed') {
      return
    }
    setResuming(true)
    void callStructuredAgentSession(target, 'agentSession.resumeUsageLimitContinue', {
      sessionId,
      turnItemId,
      resetsAt
    })
      .catch(() =>
        toast.error(
          translate(
            'components.native-chat.usageLimitAutoContinue.resumeFailed',
            "Couldn't re-enable automatic continuation. Try again."
          )
        )
      )
      .finally(() => setResuming(false))
  }, [resuming, setResuming, readCutState, target, sessionId, turnItemId, resetsAt])
  const auto = useMemo<NativeChatUsageLimitAutoContinueState | null>(() => {
    const kind =
      capability === 'supported'
        ? nativeChatUsageLimitAutoContinueKind(cutState, {
            schedulable,
            localHost: target.kind === 'local'
          })
        : null
    if (kind === null || autoAt === undefined) {
      return null
    }
    const rearm = cutState !== 'failed' ? { resumeDisabled: resuming, resume } : {}
    return kind === 'scheduled'
      ? {
          kind,
          resetsAt: switchResetAt ?? autoAt,
          cancelDisabled: cancelling,
          cancel,
          ...rearm
        }
      : { kind, ...rearm }
  }, [
    capability,
    autoAt,
    switchResetAt,
    cutState,
    schedulable,
    target.kind,
    cancelling,
    cancel,
    resuming,
    resume
  ])
  const unavailable = nativeChatUsageLimitAutoContinueUnavailable(capability, cutState, {
    localHost: target.kind === 'local'
  })
  return useMemo(
    () => ({
      auto,
      unavailable,
      // The host's time, as its refusals use: past this reset while the account still shows spent.
      continueAt,
      limitedAccount:
        (limitedAccount &&
          limitedAccountMethod &&
          antigravityChatAuthMethodLabel(limitedAccountMethod, t)) ||
        limitedAccount,
      pick: picked ? { account: pickedAccount, spent: pickedSpent } : null,
      switchHold
    }),
    [
      auto,
      unavailable,
      continueAt,
      limitedAccount,
      limitedAccountMethod,
      t,
      picked,
      pickedAccount,
      pickedSpent,
      switchHold
    ]
  )
}
