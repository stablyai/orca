import type { AgentSessionAccountKind } from '../../../../../../shared/agent-session/failures/agent-session-availability'
import { useCallback, useEffect, useMemo, useRef, type RefObject } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store/index'
import {
  readWslHostChatOfferForLaunch,
  useWslHostChatOfferSettingUp
} from '@/lib/agent-session/launch/structured-chat-wsl-host-offer'
import { useNativeChatHostSetup } from '../../host-access/native-chat-host-setup'
import {
  nativeChatAgySignedOutBeforeSend,
  nativeChatSignInAccount
} from '../../host-access/native-chat-sign-in-account'
import { useNativeChatSignInVisibilityStore } from '../../host-access/use-native-chat-sign-in-visibility'
import {
  useNativeChatSignInDock,
  useNativeChatSignInRefusalState
} from '../../host-access/use-native-chat-sign-in-dock'
import { useAntigravityChatAuthDetection } from '@/runtime/provider-accounts/sign-in/antigravity-chat-auth-detection'
import { isAntigravityGoogleMethod } from '@/components/provider-accounts/antigravity-chat-runtime-sign-in-policy'
import { useNativeChatAvailabilityNotice } from './use-native-chat-availability-notice'
import { structuredSessionNotices } from './native-chat-structured-session-notices'
import { structuredAgentSessionHostPlace } from '../../pane/ownership/use-structured-agent-session-host-label'
import type { NativeChatStructuredViewProps } from '../../native-chat-view-types'
import type { useNativeChatProvisionalLaunch } from '../../host-access/use-native-chat-provisional-launch'
import type { useStructuredNativeChatSubmitReveal } from '../../pane/actions/use-structured-native-chat-submit-reveal'
import type { useStructuredAgentSession } from '../../session/structured/use-structured-agent-session'
import type { NativeChatInterruptedContinuation } from '../../usage/NativeChatInterruptedContinue'
import type { NativeChatViewState } from '../../session/status/native-chat-view-state'
import type { StructuredAgentSessionReadFailureNotice } from './structured-agent-session-read-failure-notice'
import type { useNativeChatInstallSlot } from '../../host-access/NativeChatInstallSlot'
import type { useNativeChatHostSendGate } from '../../host-access/use-native-chat-host-send-gate'
import type { NativeChatComposerNotice } from '../../composer/controls/native-chat-composer-notice'
import type { AgentSessionFailureFact } from '../../../../../../shared/agent-session/failures/agent-session-failure'
import { executionHostIdForStructuredTarget } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import type { NativeChatDockJoinTarget } from '../../pane/dock/native-chat-dock-joined-card'
import { useUsageLimitDockFocusRecovery } from '../../usage/native-chat-usage-limit-dock-focus'
import { useTranslate } from '../../../../i18n/use-translate'
import { rowsBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { agentSessionSignInCommand } from '../../../../../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'

export function useNativeChatStructuredPaneNotices({
  props,
  ownerWorktreeId,
  provisionalLaunch,
  submits,
  startFailures,
  controller,
  continuation,
  deliveryNotices,
  agentLabel,
  viewState,
  readFailure,
  composerError,
  install,
  hostSendGate,
  hostNotice,
  kickoffSignIn,
  rootRef,
  composerShown,
  answerablePrompt,
  questionAnswerInputRef,
  focusComposer,
  stopping
}: {
  props: Omit<NativeChatStructuredViewProps, 'mode'>
  ownerWorktreeId: string | null
  provisionalLaunch: ReturnType<typeof useNativeChatProvisionalLaunch>
  submits: ReturnType<typeof useStructuredNativeChatSubmitReveal>
  startFailures: readonly AgentSessionFailureFact[]
  controller: ReturnType<typeof useStructuredAgentSession>
  continuation: NativeChatInterruptedContinuation
  deliveryNotices: Parameters<typeof useNativeChatAvailabilityNotice>[0]['deliveryNotices']
  agentLabel: string
  viewState: NativeChatViewState
  readFailure: StructuredAgentSessionReadFailureNotice | null
  composerError: Parameters<typeof structuredSessionNotices>[0]['composerError']
  install: ReturnType<typeof useNativeChatInstallSlot>
  hostSendGate: ReturnType<typeof useNativeChatHostSendGate>
  /** The account a new bot's refused kickoff needs signed in, which its setup card offers. */
  kickoffSignIn?: { account?: AgentSessionAccountKind } | null
  hostNotice: NativeChatComposerNotice | null
  rootRef: RefObject<HTMLDivElement | null>
  composerShown: boolean
  answerablePrompt: boolean
  questionAnswerInputRef: RefObject<HTMLTextAreaElement | null>
  focusComposer: () => void
  stopping: boolean
}) {
  const t = useTranslate()
  const joinTo: NativeChatDockJoinTarget = composerShown
    ? 'composer'
    : answerablePrompt
      ? 'prompt'
      : 'standalone'
  const scopeKey = JSON.stringify([
    executionHostIdForStructuredTarget(props.target),
    props.sessionId,
    controller.epoch ?? null
  ])
  const focusController = useUsageLimitDockFocusRecovery({
    rootRef,
    isVisible: props.isVisible,
    scopeKey,
    composerShown,
    answerablePrompt,
    questionAnswerInputRef,
    focusComposer
  })
  const launch = useMemo(
    () => ({ ...provisionalLaunch, retry: submits.retryLaunch }),
    [provisionalLaunch, submits.retryLaunch]
  )
  const kickoffOwed = kickoffSignIn != null
  const details = provisionalLaunch.failure?.details
  const { demandModelCatalog } = controller.optionSurface
  const installing = install.slot.kind === 'install'
  // A listing read before Orca installed the agent said it was missing; read again once installed.
  const wasInstalling = useRef(installing)
  useEffect(() => {
    if (wasInstalling.current && !installing) {
      demandModelCatalog?.()
    }
    wasInstalling.current = installing
  }, [installing, demandModelCatalog])
  const launchFailed = provisionalLaunch.lifecycle === 'failed'
  const { retryLaunch } = submits
  // Stable so the setup context only changes with its own state, not every streamed token.
  const onRechecked = useCallback(() => {
    demandModelCatalog?.()
    if (launchFailed) {
      retryLaunch()
    }
  }, [demandModelCatalog, launchFailed, retryLaunch])
  const detection = useAntigravityChatAuthDetection(install.antigravityAuth?.host ?? null)
  const agySignedOut = isAntigravityGoogleMethod(detection?.method) && detection?.agySignedOut
  const unavailable =
    controller.unavailable ?? nativeChatAgySignedOutBeforeSend(agySignedOut, controller.submissions)
  const structureRows = rowsBesideStreamedText(controller.journalItems)
  const account = useMemo(
    () =>
      nativeChatSignInAccount({
        unavailable,
        launchDetails: details,
        items: structureRows,
        submissions: controller.submissions,
        kickoff: kickoffSignIn
      }),
    [unavailable, details, structureRows, controller.submissions, kickoffSignIn]
  )
  const wslHostOffer = useAppStore(
    useShallow((s) => readWslHostChatOfferForLaunch(s, provisionalLaunch, ownerWorktreeId))
  )
  const wslHostOfferSettingUp = useWslHostChatOfferSettingUp(wslHostOffer?.distro)
  const hasLoginCommand = Boolean(
    agentSessionSignInCommand(props.agent, { account, remote: props.target.kind !== 'local' })
  )
  const refusal = useNativeChatSignInRefusalState({
    scopeKey,
    structureRows,
    submissions: controller.submissions,
    provisionalLaunch,
    submits,
    unavailable: installing || install.signIn ? null : unavailable,
    hasWslHostOffer: wslHostOffer !== null,
    hasLoginCommand
  })
  const setup = useNativeChatHostSetup({
    ...props,
    worktreeId: ownerWorktreeId,
    account,
    failure: provisionalLaunch.failure,
    startFailures,
    journalItems: controller.journalItems,
    refusalResetKey: refusal.refusalResetKey,
    onExternalSignInHandoff: focusController.releaseForExternalHandoff,
    onRechecked
  })
  const availability = useNativeChatAvailabilityNotice({
    unavailable: installing || install.signIn ? null : unavailable,
    setup,
    agent: props.agent,
    wslDistro: continuation.view.wslDistro,
    launchFailure: provisionalLaunch.lifecycle === 'failed' ? provisionalLaunch.failure : null,
    journalItems: controller.journalItems,
    submissions: controller.submissions,
    deliveryNotices
  })
  const effectiveLaunch = useMemo(
    () => (installing ? { ...launch, lifecycle: null } : launch),
    [installing, launch]
  )
  const hostName = structuredAgentSessionHostPlace(
    continuation.view.remoteHost,
    continuation.view.hostLabel,
    t
  )
  const sessionError =
    viewState.kind === 'error' || !readFailure ? controller.error : readFailure.text
  const readRefusal = viewState.kind !== 'error' && readFailure ? controller.readRefusal : undefined
  const activeComposerError = composerError ?? continuation.continueError
  const notices = useMemo(() => {
    const base = structuredSessionNotices(
      {
        launch: effectiveLaunch,
        agentLabel,
        hostName,
        sessionError,
        readRefusal,
        composerError: activeComposerError,
        setup,
        availability,
        hostPermission: hostSendGate.notice,
        wslHostOffer,
        wslHostOfferSettingUp
      },
      t
    )
    return hostNotice ? [...base, hostNotice] : base
  }, [
    effectiveLaunch,
    agentLabel,
    hostName,
    sessionError,
    readRefusal,
    activeComposerError,
    setup,
    availability,
    hostSendGate.notice,
    wslHostOffer,
    wslHostOfferSettingUp,
    hostNotice,
    t
  ])

  // Two-surface ownership (`dock` vs `transcript`): Install strip, Antigravity inline strip, and
  // new-bot kickoffSignIn still suppress both the sign-in dock card and transcript Sign in.
  const signInSuppressed = installing || install.signIn !== null || kickoffOwed
  const visibility = useNativeChatSignInVisibilityStore(rootRef, props.isVisible)
  const signInNotices = useMemo(
    () => notices.filter((notice) => notice.signIn !== undefined),
    [notices]
  )
  // Sign-in notices now live in the joined dock card, never in NativeChatComposerNotices.
  const composerNotices = useMemo(
    () => notices.filter((notice) => notice.signIn === undefined),
    [notices]
  )

  const sendBlockedReason = hostSendGate.sendBlockedReason ?? install.sendBlockedReason
  const signInDock = useNativeChatSignInDock({
    agent: props.agent,
    agentLabel,
    account,
    suppressed: signInSuppressed,
    owner: visibility.snapshot.owner,
    setup,
    signInNotices,
    refusal,
    provisionalLaunch,
    submits,
    hasWslHostOffer: wslHostOffer !== null,
    sendBlockedReason,
    stopping
  })

  const rowSetup = useMemo(
    () => ({
      ...setup,
      signInInComposer: signInSuppressed,
      signInVisibility: visibility.store,
      signInOwner: visibility.snapshot.owner,
      signInOwnerKey: visibility.snapshot.ownerKey,
      onInlineSignInFocus: focusController.markInlineSurfaceFocused
    }),
    [
      setup,
      signInSuppressed,
      visibility.store,
      visibility.snapshot.owner,
      visibility.snapshot.ownerKey,
      focusController.markInlineSurfaceFocused
    ]
  )
  return {
    setup: rowSetup,
    notices: composerNotices,
    dock: {
      shown: !readFailure?.final,
      joinTo,
      scopeKey,
      rootRef,
      focusController,
      signInDock
    }
  }
}
