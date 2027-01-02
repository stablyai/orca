import type { AgentSessionAccountKind } from '../../../../../../shared/agent-session/failures/agent-session-availability'
import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useShallow } from '@/store/shallow'
import { useAppStore } from '@/store/index'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import {
  readWslHostChatOfferForLaunch,
  useWslHostChatOfferSettingUp
} from '@/lib/agent-session/launch/structured-chat-wsl-host-offer'
import {
  chatRefusedForWslFolder,
  movedProjectChatAction,
  readMovedProjectChat
} from '@/lib/agent-session/launch/structured-chat-moved-project'
import { useNativeChatHostSetup } from '../../host-access/native-chat-host-setup'
import {
  nativeChatAgySignedOutBeforeSend,
  nativeChatSignInAccount
} from '../../host-access/native-chat-sign-in-account'
import { useAntigravityChatAuthDetection } from '@/runtime/provider-accounts/sign-in/antigravity-chat-auth-detection'
import { useAntigravityChatSignIn } from '@/components/provider-accounts/use-antigravity-chat-sign-in'
import { isAntigravityGoogleMethod } from '@/components/provider-accounts/antigravity-chat-runtime-sign-in-policy'
import { useNativeChatAvailabilityNotice } from './use-native-chat-availability-notice'
import { useNativeChatStartFailureNotice } from './use-native-chat-start-failure-notice'
import { structuredSessionNotices } from './native-chat-structured-session-notices'
import { structuredAgentSessionHostPlace } from '../../pane/ownership/use-structured-agent-session-host-label'
import type { NativeChatStructuredViewProps } from '../../native-chat-view-types'
import type { useNativeChatProvisionalLaunch } from '../../host-access/use-native-chat-provisional-launch'
import type { useStructuredNativeChatSubmitReveal } from '../../pane/actions/use-structured-native-chat-submit-reveal'
import type { useStructuredAgentSession } from '../../session/structured/use-structured-agent-session'
import type { NativeChatInterruptedContinuation } from '../../usage/NativeChatInterruptedContinue'
import type { NativeChatViewState } from '../../session/status/native-chat-view-state'
import type { StructuredAgentSessionReadFailureNotice } from './structured-agent-session-read-failure-notice'
import {
  nativeChatInstallShown,
  type useNativeChatInstallSlot
} from '../../host-access/NativeChatInstallSlot'
import type { useNativeChatHostSendGate } from '../../host-access/use-native-chat-host-send-gate'
import type { NativeChatForkSurface } from '../actions/use-native-chat-fork'
import type { NativeChatComposerNotice } from '../../composer/controls/native-chat-composer-notice'
import {
  readAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../../../shared/agent-session/failures/agent-session-failure'
import { useTranslate } from '../../../../i18n/use-translate'
import { rowsBesideStreamedText } from '../../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import { currentGoalStopRecovery } from '#shared/agent-session/view/structured-agent-session-stop-control'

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
  sessionActive = false,
  hostPhase = null,
  hostSendGate,
  hostNotice,
  kickoffSignIn,
  fork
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
  sessionActive?: boolean
  hostPhase?: 'starting' | 'ready' | null
  hostSendGate: ReturnType<typeof useNativeChatHostSendGate>
  /** The account a new bot's refused kickoff needs signed in, which its setup card offers. */
  kickoffSignIn?: { account?: AgentSessionAccountKind } | null
  hostNotice: NativeChatComposerNotice | null
  fork: NativeChatForkSurface | undefined
}) {
  const t = useTranslate()
  const launch = { ...provisionalLaunch, retry: submits.retryLaunch }
  const kickoffOwed = kickoffSignIn != null
  const details = provisionalLaunch.failure?.details
  const { demandModelCatalog } = controller.optionSurface
  const installing = nativeChatInstallShown(install.slot)
  const installsInTerminal = install.slot.kind === 'terminalInstall'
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
  // A Google-method Antigravity chat hears agy is signed out before its first send; advisory, as
  // the host's other verdicts: Send isn't held, since a login agy gets elsewhere isn't seen at once.
  // A pick of Antigravity isn't the chat's own agent, so its sign-in state says nothing here.
  const antigravityHost =
    props.agent === 'antigravity' ? (install.antigravityAuth?.host ?? null) : null
  const detection = useAntigravityChatAuthDetection(antigravityHost)
  const antigravitySignIn = useAntigravityChatSignIn(antigravityHost)
  const agySignedOut =
    !sessionActive &&
    isAntigravityGoogleMethod(detection?.method) &&
    detection?.agySignedOut &&
    antigravitySignIn.auth !== 'signedIn'
  const rawUnavailable =
    controller.unavailable ?? nativeChatAgySignedOutBeforeSend(agySignedOut, controller.submissions)
  const unavailable =
    props.agent === 'antigravity' && sessionActive && rawUnavailable?.reason === 'notSignedIn'
      ? null
      : rawUnavailable
  // The host names which account is signed out; a managed-account sign-in can't fix the system one.
  // Failures are status and turn rows, so a streamed reply's text revision keeps the last walk.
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
  const latestSubmission = controller.submissions.at(-1)
  const hasSignInNotice =
    account !== undefined ||
    unavailable?.reason === 'notSignedIn' ||
    details?.reason === 'notSignedIn' ||
    startFailures.some((fact) => fact.kind === 'notSignedIn') ||
    (latestSubmission?.dispatchState === 'rejected' &&
      readAgentSessionFailureFact(latestSubmission.rejection)?.kind === 'notSignedIn')
  const setup = useNativeChatHostSetup({
    ...props,
    worktreeId: ownerWorktreeId,
    account,
    hasSignInNotice,
    failure: provisionalLaunch.failure,
    startFailures,
    journalItems: controller.journalItems,
    onRechecked
  })
  const availability = useNativeChatAvailabilityNotice({
    // While Install or the sign-in strip shows, it already says what is missing and offers the fix.
    unavailable: installing || install.signIn ? null : unavailable,
    setup,
    agent: props.agent,
    wslDistro: continuation.view.wslDistro,
    launchFailure: provisionalLaunch.lifecycle === 'failed' ? provisionalLaunch.failure : null,
    journalItems: controller.journalItems,
    submissions: controller.submissions,
    deliveryNotices
  })
  const wslHostOffer = useAppStore(
    useShallow((s) => readWslHostChatOfferForLaunch(s, provisionalLaunch, ownerWorktreeId))
  )
  const wslHostOfferSettingUp = useWslHostChatOfferSettingUp(wslHostOffer?.distro)
  const movedChat = useAppStoreFieldsWhen(
    chatRefusedForWslFolder(provisionalLaunch, props.target.kind === 'local'),
    [
      'wslMovedProjects',
      'runtimeEnvironments',
      'worktreesByRepo',
      'folderWorkspaces',
      'projectGroups'
    ],
    useShallow((s) => readMovedProjectChat(s, ownerWorktreeId)),
    null
  )
  // While Install shows, it says what to do; a start failure's "send again" or Retry can't help.
  const notices = structuredSessionNotices(
    {
      launch: installing ? { ...launch, lifecycle: null } : launch,
      agentLabel,
      hostName: structuredAgentSessionHostPlace(
        continuation.view.remoteHost,
        continuation.view.hostLabel,
        t
      ),
      // Said once: on the pane when the failure took it, else in the composer's notices.
      sessionError:
        viewState.kind === 'error' || !readFailure ? controller.error : readFailure.text,
      readRefusal: viewState.kind !== 'error' && readFailure ? controller.readRefusal : undefined,
      composerError: composerError ?? continuation.continueError,
      setup,
      availability,
      hostPermission: hostSendGate.notice,
      wslHostOffer,
      wslHostOfferSettingUp,
      movedProject: movedChat && {
        chat: movedChat,
        action: movedProjectChatAction(movedChat, props, t)
      }
    },
    t
  )
  const startFailure = useNativeChatStartFailureNotice({
    live: { items: controller.liveJournalItems, submissions: controller.liveSubmissions },
    phase: hostPhase,
    agentName: agentLabel,
    host: continuation.view,
    fork
  })
  if (startFailure && !installing) {
    notices.push(startFailure)
  }
  if (hostNotice) {
    notices.push(hostNotice)
  }
  const goalStop = useMemo(
    () =>
      props.agent === 'gajae-code'
        ? currentGoalStopRecovery(controller.liveJournalItems, controller.fence)
        : undefined,
    [props.agent, controller.liveJournalItems, controller.fence]
  )
  if (goalStop && !hostNotice) {
    notices.push({
      key: 'goal-stop-recovery',
      kind: 'error',
      text: t(
        'components.native-chat.goalStopRecovery.message',
        'Confirm the goal is stopped before choosing a message to send.'
      ),
      action: {
        label: controller.stopPressed
          ? t('components.native-chat.status.stopping', 'Stopping…')
          : t('components.native-chat.goalStopRecovery.stop', 'Stop work'),
        disabled: controller.stopPressed,
        onClick: () => void controller.confirmGoalStop(goalStop)
      }
    })
  }
  // One Sign in on screen: while the composer's notice or Antigravity's sign-in strip has it,
  // transcript rows only say what wasn't sent.
  const signInInComposer =
    install.signIn !== null || notices.some((notice) => notice.signIn !== undefined)
  // A new bot's setup card offers the kickoff's sign-in, so the composer doesn't repeat it.
  const shown = kickoffOwed ? notices.filter((notice) => notice.signIn === undefined) : notices
  // The install view has the one Install, and once the agent is there none is left to offer.
  const hideRowInstall = installsInTerminal || install.agentFound
  const backgroundWork = controller.backgroundTasks.holdsWork
  const rowSetup = useMemo(
    () => ({
      ...setup,
      signInInComposer,
      backgroundWork,
      ...(hideRowInstall ? { install: null } : {})
    }),
    [setup, signInInComposer, backgroundWork, hideRowInstall]
  )
  return { setup: rowSetup, notices: shown }
}
