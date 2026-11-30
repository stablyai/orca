import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { AgentSessionAccountKind } from '../../../../../shared/agent-session/failures/agent-session-availability'
import { selectSignInSendTarget } from '../../../../../shared/native-chat/sign-in/native-chat-sign-in-state'
import type { NativeChatComposerNotice } from '../composer/controls/native-chat-composer-notice'
import type { NativeChatSignInDockView } from '../pane/dock/NativeChatDockJoinedCardHost'
import type { useStructuredNativeChatSubmitReveal } from '../pane/actions/use-structured-native-chat-submit-reveal'
import type { NativeChatHostSetup } from './native-chat-host-setup'
import {
  nativeChatNotSignedInSentence,
  nativeChatSignInNoticeView
} from './native-chat-sign-in-notice'
import type { NativeChatSignInOwner } from './native-chat-sign-in-visibility'
import type { useNativeChatProvisionalLaunch } from './use-native-chat-provisional-launch'
import type { NativeChatSignInRefusalState } from './use-native-chat-sign-in-refusal-state'

export {
  useNativeChatSignInRefusalState,
  type NativeChatSignInRefusalState
} from './use-native-chat-sign-in-refusal-state'

/**
 * Builds the `NativeChatSignInDockView` consumed by `NativeChatDockJoinedCardHost`.
 * Strictly enforces PR 3a neutral path (`signedOut` / `unconfirmed` only), real combined send gate,
 * and dispatching solely through `submits.retryLaunch()` / `submits.queuedMessages.steer()`.
 */
export function useNativeChatSignInDock(input: {
  agent: string
  agentLabel: string
  account: AgentSessionAccountKind | undefined
  suppressed: boolean
  owner: NativeChatSignInOwner
  setup: NativeChatHostSetup
  signInNotices: readonly NativeChatComposerNotice[]
  refusal: NativeChatSignInRefusalState
  provisionalLaunch: ReturnType<typeof useNativeChatProvisionalLaunch>
  submits: ReturnType<typeof useStructuredNativeChatSubmitReveal>
  hasWslHostOffer: boolean
  sendBlockedReason: string | null
  stopping: boolean
}): NativeChatSignInDockView | null {
  const {
    agent,
    agentLabel,
    account,
    suppressed,
    owner,
    setup,
    signInNotices,
    refusal,
    provisionalLaunch,
    submits,
    hasWslHostOffer,
    sendBlockedReason,
    stopping
  } = input
  const t = useTranslate()

  const noticeWithSignIn = signInNotices.find((notice) => notice.signIn !== undefined)
  const signInView =
    noticeWithSignIn?.signIn ??
    (refusal.hasActiveSignInRefusal
      ? nativeChatSignInNoticeView({ kind: 'notSignedIn', agent, account, setup }, t)
      : null)

  const headCard = submits.queuedMessages.cards[0]
  const headPending = headCard ? submits.queuedMessages.pending(headCard.messageId) : null

  const sendTarget = useMemo(() => {
    const failure = provisionalLaunch.failure
    return selectSignInSendTarget({
      launch: {
        lifecycle: provisionalLaunch.lifecycle,
        failureReason: failure?.details?.reason,
        isOtherFolder:
          failure?.code === 'agent_session_identity_required' &&
          failure.details?.otherFolder === true,
        hasWslHostOffer,
        starting: provisionalLaunch.starting,
        hasFirstMessage: provisionalLaunch.hasFirstMessage
      },
      queue: {
        cards: submits.queuedMessages.cards,
        mailLeads: submits.queuedMessages.mailLeads,
        queueCapable: submits.queuedMessages.queueCapable,
        editingMessageId: submits.queuedMessages.editor?.messageId,
        pendingForHead: headPending,
        queuePending: submits.queuedMessages.queuePending,
        stopping: submits.queuedMessages.stopping
      },
      hasLoginCommand: Boolean(setup.signIn?.loginCommand),
      sendBlockedReason,
      stopping
    })
  }, [
    provisionalLaunch.lifecycle,
    provisionalLaunch.failure,
    provisionalLaunch.starting,
    provisionalLaunch.hasFirstMessage,
    hasWslHostOffer,
    submits.queuedMessages.cards,
    submits.queuedMessages.mailLeads,
    submits.queuedMessages.queueCapable,
    submits.queuedMessages.editor?.messageId,
    headPending,
    submits.queuedMessages.queuePending,
    submits.queuedMessages.stopping,
    setup.signIn?.loginCommand,
    sendBlockedReason,
    stopping
  ])

  const sendGuardRef = useRef(false)
  const latestSendRef = useRef({
    sendTarget,
    submits,
    sendBlockedReason,
    stopping,
    provisionalLaunch
  })
  useLayoutEffect(() => {
    latestSendRef.current = { sendTarget, submits, sendBlockedReason, stopping, provisionalLaunch }
  }, [sendTarget, submits, sendBlockedReason, stopping, provisionalLaunch])

  useEffect(() => {
    if (!provisionalLaunch.starting) {
      sendGuardRef.current = false
    }
  }, [provisionalLaunch.starting])

  const onSendTarget = useCallback(() => {
    const live = latestSendRef.current
    const target = live.sendTarget
    if (
      !target ||
      target.disabled ||
      live.sendBlockedReason !== null ||
      live.stopping ||
      live.provisionalLaunch.starting ||
      sendGuardRef.current
    ) {
      return
    }
    sendGuardRef.current = true
    if (target.kind === 'retryLaunch') {
      live.submits.retryLaunch()
      queueMicrotask(() => {
        sendGuardRef.current = false
      })
      return
    }
    void live.submits.queuedMessages.steer(target.messageId).finally(() => {
      sendGuardRef.current = false
    })
  }, [])

  // Live-region event id: advances ONLY on genuine new refusal OR explicit sign-in open failure.
  const failedId = signInView?.attemptFailedEventId ?? 0
  const [liveState, setLiveState] = useState<{
    refusalId: number
    failedId: number
    seq: number
    event: { id: number; text: string } | null
  }>(() => ({
    refusalId: refusal.refusalAnnouncementId,
    failedId,
    seq: 0,
    event: null
  }))

  if (suppressed || !signInView) {
    // Keep watermarks synced while suppressed/inactive so no stale refusal announces later (F6b).
    if (
      liveState.event !== null ||
      liveState.refusalId !== refusal.refusalAnnouncementId ||
      liveState.failedId !== failedId
    ) {
      setLiveState({
        refusalId: refusal.refusalAnnouncementId,
        failedId,
        seq: liveState.seq,
        event: null
      })
    }
  } else if (!signInView.unconfirmed && refusal.refusalAnnouncementId > liveState.refusalId) {
    const seq = liveState.seq + 1
    setLiveState({
      refusalId: refusal.refusalAnnouncementId,
      failedId: liveState.failedId,
      seq,
      event: { id: seq, text: nativeChatNotSignedInSentence(agentLabel, t) }
    })
  } else if (failedId > liveState.failedId) {
    const seq = liveState.seq + 1
    setLiveState({
      refusalId: liveState.refusalId,
      failedId,
      seq,
      event: {
        id: seq,
        text: t(
          'components.native-chat.signInCard.openFailed',
          'Could not start sign-in. Try again.'
        )
      }
    })
  } else if (refusal.refusalAnnouncementId > liveState.refusalId) {
    setLiveState({
      refusalId: refusal.refusalAnnouncementId,
      failedId: liveState.failedId,
      seq: liveState.seq,
      event: liveState.event
    })
  }
  const liveEvent = liveState.event

  return useMemo<NativeChatSignInDockView | null>(() => {
    if (suppressed || !signInView) {
      return null
    }
    const diagnostic = noticeWithSignIn?.signInDetails ?? refusal.diagnostic
    // PR 3a runtime state is strictly `'signedOut'` or `'unconfirmed'` — NEVER `'signedIn'`.
    const cardState = signInView.unconfirmed ? ('unconfirmed' as const) : ('signedOut' as const)
    return {
      owner,
      announcement: liveEvent,
      card:
        owner === 'dock'
          ? {
              agentName: agentLabel,
              state: cardState,
              signInButton: signInView.button,
              slashCommandStep: signInView.slashCommandStep,
              sendTarget,
              onSendTarget,
              diagnostic
            }
          : null
    }
  }, [
    suppressed,
    signInView,
    noticeWithSignIn?.signInDetails,
    refusal.diagnostic,
    owner,
    liveEvent,
    agentLabel,
    sendTarget,
    onSendTarget
  ])
}
