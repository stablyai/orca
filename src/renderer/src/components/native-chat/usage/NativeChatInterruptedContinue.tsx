import { useNativeChatUsageLimitAutoContinue } from '@/components/native-chat/usage/use-native-chat-usage-limit-auto-continue'
import { useCallback, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Play } from 'lucide-react'
import { useNativeChatViewGuard } from '../pane/ownership/native-chat-view-memory'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

import { wslHostDistroForTarget } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AgentType } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { AGENT_SESSION_SEND_USAGE_LIMIT_CONTINUATION_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/lifecycle/operations/agent-session-create-capabilities'
import { completeNativeChatStructuredUserAction } from '@/components/native-chat/composer/submit/native-chat-structured-user-action'
import {
  getStructuredAgentSessionPendingSends,
  publishStructuredAgentSessionSends,
  type StructuredAgentSessionPendingSend
} from '@/lib/agent-session/messaging/structured-agent-session-pending-sends'
import { AGENT_SESSION_RETRY_REJECTED_SEND_RUNTIME_CAPABILITY } from '#shared/agent-session/capabilities/agent-session-runtime-capabilities'
import {
  latestRejectedSendRetry,
  rejectedSendRetryFailure
} from '#shared/native-chat/transcript/continuation/native-chat-rejected-send-retry'
import { agentSessionWriteNoticeParts } from '#shared/agent-session/failures/agent-session-refusal-notice'
import { agentSessionWriteNoticeText } from '@/lib/agent-session/failure-text/agent-session-write-notice-text'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '../../../../../shared/agent-session/agent-session-wire'
import { queueUsageLimitApplies } from '../queue/structured-agent-session-queue-request'
import { latestNativeChatOrcaStopCut } from '../../../../../shared/native-chat/transcript/continuation/native-chat-orca-stop-cut'
import { rowsBesideStreamedText } from '../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import {
  latestNativeChatTurnItemIdSinceSend,
  latestNativeChatUsageLimitCut,
  latestUnresolvedNativeChatUsageLimitCut,
  NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE
} from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { AGENT_SESSION_CONTINUE_INTERRUPTED_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/lifecycle/stopping/agent-session-continue-interrupted-capability'
import {
  failNativeChatInterruptedContinue,
  nativeChatInterruptedContinueState,
  NO_NATIVE_CHAT_INTERRUPTED_CONTINUE_ATTEMPT,
  nativeChatInterruptedContinueAccepted
} from '../../../../../shared/native-chat/transcript/continuation/native-chat-interrupted-continue'
import type { NativeChatOrcaStopView } from '@/components/native-chat/messages/notices/native-chat-orca-stop-context'
import { useStructuredAgentSessionHostLabel } from '@/components/native-chat/pane/ownership/use-structured-agent-session-host-label'
import { useNativeChatTargetRestartResuming } from '@/components/native-chat-recovery/offers/native-chat-restart-runtimes'
import { useNativeChatLaunchResumePending } from '@/components/native-chat-recovery/offers/native-chat-launch-resume-decision'
import type { NativeChatComposerNoticeContent } from '@/components/native-chat/composer/controls/native-chat-composer-notice'
import type { NativeChatStructuredComposerTransport } from '@/components/native-chat/composer/submit/native-chat-structured-composer-transport'

export type NativeChatInterruptedContinuation = {
  /** Host identity and continuation availability for the cut’s transcript row. */
  view: NativeChatOrcaStopView
  /** Show a failed Continue until retry, dismissal or continuation from any client. */
  continueError: (NativeChatComposerNoticeContent & { onDismiss: () => void }) | null
}

/** Retry on the newest message's failed start. A host that already moved on sends nothing. */
function useRejectedSendRetry(
  input: Pick<
    Parameters<typeof useNativeChatInterruptedContinuation>[0],
    'target' | 'sessionId' | 'submissions' | 'isWorking' | 'reportComposerError' | 'focusComposer'
  >,
  rows: readonly AgentJournalRenderItem[]
): NonNullable<NativeChatOrcaStopView['rejectedSendRetry']> | null {
  const { target, sessionId, submissions, isWorking, reportComposerError, focusComposer } = input
  const supported =
    useStructuredAgentSessionHostCapabilityState(
      target,
      AGENT_SESSION_RETRY_REJECTED_SEND_RUNTIME_CAPABILITY
    ) === 'supported'
  const offered = useMemo(
    () => (supported && !isWorking ? latestRejectedSendRetry(rows, submissions) : null),
    [supported, isWorking, rows, submissions]
  )
  // Kept with the chat tab, as Continue's is: a returning view must not offer a press still out.
  const [asked, setAsked, readAsked] = useNativeChatViewGuard<{
    clientMessageId: string
    superseded?: true
  } | null>('rejected-send-retry', null)
  const clientMessageId = offered?.clientMessageId
  const own = asked?.clientMessageId === clientMessageId ? asked : null
  const cardId = own?.superseded ? undefined : offered?.cardId
  const retryNow = useCallback(
    (hadFocus: boolean): void => {
      if (clientMessageId === undefined || readAsked()?.clientMessageId === clientMessageId) {
        return
      }
      setAsked({ clientMessageId })
      reportComposerError(null)
      void rejectedSendRetryFailure(
        callStructuredAgentSession(target, 'agentSession.retryRejectedSend', {
          sessionId,
          clientMessageId
        })
      ).then((failure) => {
        if (failure === 'superseded') {
          setAsked({ clientMessageId, superseded: true })
        } else if (failure) {
          setAsked((current) => (current?.clientMessageId === clientMessageId ? null : current))
          reportComposerError(
            agentSessionWriteNoticeText(
              agentSessionWriteNoticeParts(failure, 'send', { retryControl: true })
            )
          )
        } else if (hadFocus) {
          focusComposer()
        }
      })
    },
    [clientMessageId, readAsked, setAsked, reportComposerError, target, sessionId, focusComposer]
  )
  const asking = own !== null
  return useMemo(
    () => (cardId === undefined ? null : { cardId, asking, retryNow }),
    [cardId, asking, retryNow]
  )
}

/** Offer continuation on the latest uncontinued stop cut; older hosts without this operation use ordinary sends. */
export function useNativeChatInterruptedContinuation(input: {
  target: RuntimeClientTarget
  agent: AgentType
  sessionId: string
  journalItems: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
  latestTurn?: AgentSessionLatestTurn | null
  /** Also true while the host may take no turn: Continue starts one. */
  isWorking: boolean
  /** Stable; a Continue click is the user's newer action, so it clears the composer's error. */
  reportComposerError: (text: string | null) => void
  /** Returns keyboard focus when the admitted control leaves the transcript. */
  focusComposer: () => void
  /** The composer's send; false when the chat took nothing. */
  transport: NativeChatStructuredComposerTransport
  pending: readonly Pick<StructuredAgentSessionPendingSend, 'phase'>[]
}): NativeChatInterruptedContinuation {
  const t = useTranslate()
  const { target, sessionId, reportComposerError, focusComposer, transport, agent } = input
  const latestTransport = useRef(transport)
  useLayoutEffect(() => {
    latestTransport.current = transport
  }, [transport])
  const hostLabel = useStructuredAgentSessionHostLabel(target)
  const wslDistro = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) =>
    wslHostDistroForTarget(target, runtimeEnvironments)
  )
  const capability = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_CONTINUE_INTERRUPTED_RUNTIME_CAPABILITY
  )
  const usageCapability = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_SEND_USAGE_LIMIT_CONTINUATION_RUNTIME_CAPABILITY
  )
  // Suppress continuation during local launch resume; paired servers own their own chats.
  const launchPending = useNativeChatLaunchResumePending() && target.kind === 'local'
  const resuming = useNativeChatTargetRestartResuming(target).includes(sessionId) || launchPending
  // Both cuts read turn, status and request rows, so a streamed reply's text revision keeps them.
  const structureRows = rowsBesideStreamedText(input.journalItems)
  const { submissions, latestTurn } = input
  const rejectedSendRetry = useRejectedSendRetry(input, structureRows)
  const cut = useMemo(
    () => latestNativeChatOrcaStopCut(structureRows, submissions, undefined, latestTurn),
    [structureRows, submissions, latestTurn]
  )
  // Any host: Continue past a usage limit is the person's own message, which every host takes.
  const usageLimitCut = useMemo(
    () => latestNativeChatUsageLimitCut(structureRows, submissions, undefined, latestTurn),
    [structureRows, submissions, latestTurn]
  )
  // Retains the dock card (with controls disabled) and its schedule/account metadata across
  // unconfirmed pending/held submissions until an accepted send or newer turn supersedes it.
  const unresolvedUsageLimitCut = useMemo(
    () =>
      latestUnresolvedNativeChatUsageLimitCut(structureRows, submissions, undefined, latestTurn),
    [structureRows, submissions, latestTurn]
  )
  // The transcript keeps this turn's usage-limit notice when the dock's card is not saying it.
  const currentTurnItemId = useMemo(
    () => latestNativeChatTurnItemIdSinceSend(structureRows, submissions, latestTurn),
    [structureRows, submissions, latestTurn]
  )
  const {
    auto: usageLimitAutoContinue,
    unavailable: usageLimitAutoContinueUnavailable,
    continueAt: usageLimitContinueAt,
    limitedAccount: usageLimitLimitedAccount,
    switchHold
  } = useNativeChatUsageLimitAutoContinue(target, sessionId, unresolvedUsageLimitCut)
  const queueLimited = useMemo(
    () =>
      queueUsageLimitApplies(
        usageLimitCut,
        unresolvedUsageLimitCut,
        structureRows,
        submissions,
        latestTurn,
        agent
      ),
    [usageLimitCut, unresolvedUsageLimitCut, structureRows, submissions, latestTurn, agent]
  )
  const queueUsageLimitContinueAt = queueLimited ? usageLimitContinueAt : undefined
  // Kept with the chat tab: a view released while Continue is being asked returns without offering it again.
  const [attempt, setAttempt] = useNativeChatViewGuard(
    'interrupted-continue',
    NO_NATIVE_CHAT_INTERRUPTED_CONTINUE_ATTEMPT
  )
  const [usageFailure, setUsageFailure] = useState<string | null>(null)
  if (usageFailure !== null && input.pending.some((entry) => entry.phase === 'sending')) {
    setUsageFailure(null)
  }
  const {
    continueAvailable,
    offeredTurnItemId: offered,
    offeredKey,
    failed: failedHere
  } = nativeChatInterruptedContinueState({
    capability,
    cut,
    isWorking: input.isWorking,
    resuming,
    attempt
  })
  const usageLimitTurnItemId =
    usageLimitCut &&
    !input.isWorking &&
    !resuming &&
    !input.pending.some((entry) => entry.phase === 'sending') &&
    !transport.sendOut &&
    transport.sendBlockedReason === undefined
      ? usageLimitCut.turnItemId
      : null
  const continueUsageLimit = useCallback(
    (hadFocus = false): void => {
      if (
        usageLimitTurnItemId === null ||
        usageCapability === 'unknown' ||
        getStructuredAgentSessionPendingSends(sessionId).some((entry) => entry.phase === 'sending')
      ) {
        return
      }
      const turnItemId = usageLimitTurnItemId
      setUsageFailure(null)
      reportComposerError(null)
      // Keeping the draft must not keep the previous send's error.
      publishStructuredAgentSessionSends(sessionId, { notice: null })
      const transport = latestTransport.current
      const admission = transport.send(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE, [], {
        callerKeepsText: true,
        ...(usageCapability === 'supported'
          ? { usageLimitContinuationOfTurnItemId: turnItemId }
          : {}),
        onSettled: (outcome) => {
          if (outcome === 'returned') {
            setUsageFailure(turnItemId)
          }
        }
      })
      if (admission === false) {
        setUsageFailure(turnItemId)
      } else {
        completeNativeChatStructuredUserAction(
          agent,
          transport,
          admission === true ? transport.onSubmitted : undefined
        )
        if (hadFocus) {
          focusComposer()
        }
      }
    },
    [usageLimitTurnItemId, usageCapability, sessionId, reportComposerError, focusComposer, agent]
  )
  const continueNow = useCallback((): void => {
    if (offered === null || offeredKey === null) {
      return
    }
    const turnItemId = offered
    const askKey = offeredKey
    setAttempt({ asked: askKey, failedOn: null })
    reportComposerError(null)
    void nativeChatInterruptedContinueAccepted(
      callStructuredAgentSession(target, 'agentSession.continueInterrupted', {
        sessionId,
        turnItemId
      })
    ).then((accepted) => {
      if (!accepted) {
        setAttempt((current) => failNativeChatInterruptedContinue(current, askKey))
      }
    })
  }, [offered, offeredKey, target, sessionId, reportComposerError, setAttempt])
  const remoteHost = target.kind === 'environment'
  const view = useMemo(
    () => ({
      hostLabel,
      remoteHost,
      wslDistro,
      continueAvailable,
      offeredTurnItemId: offered,
      continueNow,
      // While another account may take the turn over, the turn line says so in place of the limit.
      usageLimitCut: input.isWorking || switchHold ? null : unresolvedUsageLimitCut,
      usageLimitTurnItemId: switchHold ? null : usageLimitTurnItemId,
      currentTurnItemId: input.isWorking || switchHold ? null : currentTurnItemId,
      usageLimitSwitchHold: switchHold ? unresolvedUsageLimitCut : null,
      usageLimitAutoContinue,
      usageLimitAutoContinueUnavailable,
      usageLimitContinueAt,
      queueUsageLimitContinueAt,
      usageLimitLimitedAccount,
      usageLimitContinueDisabled: usageCapability === 'unknown',
      continueUsageLimit,
      rejectedSendRetry
    }),
    [
      hostLabel,
      remoteHost,
      wslDistro,
      continueAvailable,
      offered,
      continueNow,
      input.isWorking,
      unresolvedUsageLimitCut,
      usageLimitTurnItemId,
      currentTurnItemId,
      switchHold,
      usageLimitAutoContinue,
      usageLimitAutoContinueUnavailable,
      usageLimitContinueAt,
      queueUsageLimitContinueAt,
      usageLimitLimitedAccount,
      usageCapability,
      continueUsageLimit,
      rejectedSendRetry
    ]
  )
  const failedText = t(
    'components.native-chat.interruptedContinue.failed',
    "Couldn't continue this chat. Try again, or send a message."
  )
  const usageFailedHere = usageFailure !== null && usageFailure === usageLimitCut?.turnItemId
  return {
    view,
    continueError: usageFailedHere
      ? { text: failedText, onDismiss: () => setUsageFailure(null) }
      : failedHere
        ? {
            text: failedText,
            onDismiss: () => setAttempt((current) => ({ ...current, failedOn: null }))
          }
        : null
  }
}

export function NativeChatInterruptedContinueButton({
  onContinue,
  disabled,
  label,
  size = 'xs',
  explanation: shownExplanation
}: {
  onContinue: (hadFocus?: boolean) => void
  disabled?: boolean
  label?: string
  size?: 'xs' | 'toolbar'
  /** What Continue does here, when it is not picking up a reply Orca's stop cut off. */
  explanation?: string
}): React.JSX.Element {
  const t = useTranslate()
  const explanationId = useId()
  const explanation =
    shownExplanation ??
    t(
      'components.native-chat.interruptedContinue.explanation',
      'Continue, and the agent first checks whether its last step finished.'
    )
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            type="button"
            size={size}
            aria-describedby={explanationId}
            onClick={(event) =>
              onContinue(event.currentTarget === event.currentTarget.ownerDocument.activeElement)
            }
            disabled={disabled}
          >
            <Play className={size === 'toolbar' ? 'size-3.5' : undefined} />
            {label ?? t('components.native-chat.interruptedContinue.continue', 'Continue')}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {explanation}
        </TooltipContent>
      </Tooltip>
      <span id={explanationId} className="sr-only">
        {explanation}
      </span>
    </>
  )
}
