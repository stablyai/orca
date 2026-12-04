import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import {
  ANTIGRAVITY_VERIFICATION_REQUIRED,
  antigravityVerificationUrl,
  GOOGLE_ACCOUNT_VERIFICATION_HELP
} from '../../../../../shared/agent-accounts/antigravity/antigravity-account-verification'
import { agentSessionSetupFor } from '../../../../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'
import { agentSessionFailureDetailText } from '../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'
import { readWholeAgentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import type { NativeChatTextBlock } from '../../../../../shared/native-chat/native-chat-types'
import { nativeChatNoticeLook } from '../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import {
  useNativeChatOrcaStopView,
  type NativeChatOrcaStopView
} from '../messages/notices/native-chat-orca-stop-context'
import { useUsageLimitContinueClock } from '../usage/use-usage-limit-continue-clock'
import {
  useNativeChatAntigravityAuth,
  type NativeChatAntigravityAuth
} from './native-chat-antigravity-auth'
import {
  antigravityAuthFailureOutlived,
  antigravityAuthFailureReason,
  antigravityChatAuthAlternatives,
  type AntigravityAuthFailureReason,
  type AntigravityChatAuthAlternative
} from './antigravity-chat-auth-choices'
import {
  antigravityAlternativeLabel,
  antigravityAlternativeQuestion,
  antigravityAuthFailureLead
} from './antigravity-auth-words'

// The row already says these in its own words.
const ROW_SAYS_IT: ReadonlySet<AntigravityAuthFailureReason> = new Set(['signedOut', 'usageLimit'])

type AuthRecoveryDecision = {
  reason: AntigravityAuthFailureReason
  option: AntigravityChatAuthAlternative | undefined
}

function resolveAuthRecoveryDecision(
  auth: Pick<NativeChatAntigravityAuth, 'detection' | 'keyAndAdc'> | null,
  input: {
    agentName: string | undefined
    failureKind: string | undefined
    text: string
    problem: boolean
  }
): AuthRecoveryDecision | null {
  if (
    !input.problem ||
    !auth?.detection ||
    agentSessionSetupFor(input.agentName)?.agent !== 'antigravity'
  ) {
    return null
  }
  const reason = antigravityAuthFailureReason({
    failureKind: input.failureKind,
    text: input.text
  })
  if (!reason || antigravityAuthFailureOutlived(reason, input.text, auth.detection.method)) {
    return null
  }
  const [option] = antigravityChatAuthAlternatives(auth.detection)
  if (!option && (ROW_SAYS_IT.has(reason) || !auth.keyAndAdc)) {
    return null
  }
  return { reason, option }
}

type UsageLimitRecoveryStopView = Pick<
  NativeChatOrcaStopView,
  | 'usageLimitCut'
  | 'usageLimitTurnItemId'
  | 'currentTurnItemId'
  | 'usageLimitContinueAt'
  | 'usageLimitLimitedAccount'
>

/** True while a usage-limit block is still the chat's active, blocked stop (not a superseded turn
 *  and not already freed by an account/method switch or quota reset). */
export function antigravityUsageLimitStillBlocked(
  block: Pick<NativeChatTextBlock, 'usageLimitTurnItemId'>,
  stopView: UsageLimitRecoveryStopView | null | undefined,
  now = Date.now()
): boolean {
  if (
    !stopView ||
    (stopView.usageLimitCut === undefined && stopView.currentTurnItemId === undefined)
  ) {
    return true
  }
  const activeTurn =
    stopView.usageLimitCut?.turnItemId ??
    stopView.usageLimitTurnItemId ??
    stopView.currentTurnItemId ??
    null
  if (block.usageLimitTurnItemId !== undefined && block.usageLimitTurnItemId !== activeTurn) {
    return false
  }
  if (
    stopView.usageLimitLimitedAccount === undefined &&
    stopView.usageLimitContinueAt !== undefined &&
    Number.isFinite(stopView.usageLimitContinueAt) &&
    stopView.usageLimitContinueAt <= now
  ) {
    return false
  }
  return true
}

/** Whether a transcript notice block will actually render an Antigravity sign-in recovery offer. */
export function antigravityNoticeOffersAuthRecovery(
  auth: Pick<NativeChatAntigravityAuth, 'detection' | 'keyAndAdc'> | null,
  agentName: string | undefined,
  block: NativeChatTextBlock,
  stopView?: UsageLimitRecoveryStopView | null,
  now?: number
): boolean {
  if (block.orcaStop !== undefined) {
    return false
  }
  const failure = readWholeAgentSessionFailureFact(block.failure)
  if (
    failure?.kind === 'usageLimitReached' &&
    !antigravityUsageLimitStillBlocked(block, stopView, now)
  ) {
    return false
  }
  const look = nativeChatNoticeLook(block)
  return (
    resolveAuthRecoveryDecision(auth, {
      agentName,
      failureKind: failure?.kind,
      problem:
        failure !== undefined ||
        (look.kind === 'line' && (look.tone === 'error' || look.tone === 'warning')),
      text: [block.text, agentSessionFailureDetailText(failure), block.providerFrame?.payload?.head]
        .filter(Boolean)
        .join('\n')
    }) !== null
  )
}

/** A transcript notice's offer: Orca's own stop rows never offer one. */
export function NativeChatNoticeAuthRecovery({
  block,
  agentName,
  standalone = false
}: {
  block: NativeChatTextBlock
  agentName: string | undefined
  /** True when rendered without the surrounding usage-limit notice row above it, so the cause lead stays visible. */
  standalone?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const stopView = useNativeChatOrcaStopView()
  const continueClockAt =
    stopView.usageLimitLimitedAccount === undefined &&
    stopView.usageLimitContinueAt !== undefined &&
    Number.isFinite(stopView.usageLimitContinueAt)
      ? stopView.usageLimitContinueAt
      : undefined
  const continueAtPassed = useUsageLimitContinueClock(continueClockAt)
  if (block.orcaStop !== undefined) {
    return null
  }
  const failure = readWholeAgentSessionFailureFact(block.failure)
  if (
    failure?.kind === 'usageLimitReached' &&
    !antigravityUsageLimitStillBlocked(
      block,
      stopView,
      continueAtPassed && continueClockAt !== undefined ? continueClockAt : undefined
    )
  ) {
    return null
  }
  const look = nativeChatNoticeLook(block)
  if (
    agentSessionSetupFor(agentName)?.agent === 'antigravity' &&
    look.kind === 'line' &&
    look.tone === 'error' &&
    block.text === ANTIGRAVITY_VERIFICATION_REQUIRED
  ) {
    const frame = block.providerFrame
    const url =
      frame?.kind === 'failure-notice' && !frame.payload?.truncated
        ? antigravityVerificationUrl(frame.payload?.head)
        : null
    const href = url ?? GOOGLE_ACCOUNT_VERIFICATION_HELP
    return (
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <Button asChild size="xs" variant="outline">
          <a href={href} target="_blank" rel="noreferrer">
            {url
              ? t(
                  'components.native-chat.antigravityAuth.verifyGoogleAccount',
                  'Verify Google account'
                )
              : t(
                  'components.native-chat.antigravityAuth.googleVerificationHelp',
                  'Google verification help'
                )}
          </a>
        </Button>
        <span className="text-xs text-muted-foreground">{new URL(href).hostname}</span>
      </div>
    )
  }
  return (
    <NativeChatAntigravityAuthRecovery
      agentName={agentName}
      failureKind={failure?.kind}
      standalone={standalone}
      problem={
        failure !== undefined ||
        (look.kind === 'line' && (look.tone === 'error' || look.tone === 'warning'))
      }
      text={[block.text, agentSessionFailureDetailText(failure), block.providerFrame?.payload?.head]
        .filter(Boolean)
        .join('\n')}
    />
  )
}

/** Under an Antigravity failure another sign-in method gets around: says why, offers the switch. */
export function NativeChatAntigravityAuthRecovery({
  agentName,
  failureKind,
  text,
  problem,
  standalone = false
}: {
  agentName: string | undefined
  failureKind: string | undefined
  /** Everything the row shows or keeps behind Details, where a 401/403 usually is. */
  text: string
  /** The row reports a failure or warning; plain status lines never offer a switch. */
  problem: boolean
  /** True when rendered on its own without a notice card above it, so the cause lead always shows. */
  standalone?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const auth = useNativeChatAntigravityAuth()
  const decision = resolveAuthRecoveryDecision(auth, { agentName, failureKind, text, problem })
  if (!auth || !decision) {
    return null
  }
  const { reason, option } = decision
  const lead = !standalone && ROW_SAYS_IT.has(reason) ? null : antigravityAuthFailureLead(reason, t)
  const offer = option
    ? antigravityAlternativeQuestion(option, t)
    : t(
        'components.native-chat.antigravityAuth.otherWays',
        'You can sign in with an API key or gcloud instead.'
      )
  return (
    <div
      data-antigravity-auth-recovery=""
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border bg-card/60 px-3 py-2 text-sm text-chat-foreground"
    >
      <p className="min-w-0 flex-1 basis-60">
        {lead ? <span className="font-medium">{lead} </span> : null}
        {offer}
      </p>
      <div className="flex shrink-0 items-center gap-2">
        {option ? (
          <Button
            type="button"
            size="xs"
            disabled={auth.switching !== null}
            onClick={() => auth.switchTo(option.method)}
          >
            {antigravityAlternativeLabel(option, t)}
          </Button>
        ) : null}
        <Button type="button" size="xs" variant="ghost" onClick={auth.openSettings}>
          {t('components.native-chat.antigravityAuth.moreOptions', 'More options…')}
        </Button>
      </div>
    </div>
  )
}
