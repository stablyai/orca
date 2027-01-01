import { errorMessage } from '#shared/errors/error-message'
import { useRuntimeHostStatusViewSelector } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { lastVerifiedRuntimeStatus } from '#shared/remote-runtime/host-status/runtime-host-status'
import { MOBILE_HOST_ACCOUNT_SIGN_IN_RUNTIME_CAPABILITY } from '#shared/remote-runtime/protocol/account-runtime-capabilities'
import { useStructuredAgentSessionHostPlace } from '../pane/ownership/use-structured-agent-session-host-label'
import { useState, useSyncExternalStore } from 'react'
import { toast } from 'sonner'
import { isClaudeAccountCancellation } from '@/lib/provider-accounts/provider-account-action-errors'
import { HostAccountSignInPrompt } from '@/components/settings/accounts/sign-in/HostAccountSignInPrompt'
import {
  hasHostAccountSignIn,
  signInClaudeAccountOnHost,
  subscribeHostAccountSignIns,
  keptSignInRunning,
  signInKeptChat
} from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import { AlertCircle, CircleCheck } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { AgentSessionAccountKind } from '../../../../../shared/agent-session/failures/agent-session-availability'
import { sayAgentSessionFailureTranslated } from '@/lib/agent-session/failure-text/agent-session-failure-words-text'
import {
  isNativeChatFailureRowResolved,
  NativeChatHostSetupContext,
  useNativeChatHostSetupView
} from './native-chat-host-setup'
import {
  nativeChatNotSignedInSentence,
  nativeChatSignInNoticeView,
  type NativeChatSignInButton,
  type NativeChatSignInNoticeView
} from './native-chat-sign-in-notice'
import { NativeChatNoticeCard } from '../messages/notices/NativeChatNoticeCard'
import {
  NativeChatDetailsDisclosure,
  type NativeChatDetailsParts
} from '../messages/diagnostics/NativeChatProviderDetails'
import { nativeChatNoticeTitle } from '../messages/notices/native-chat-notice-words'
import { useNativeChatFailedTurnSetup } from './use-native-chat-failed-turn-setup'

const TEXT = 'min-w-0 flex-1 select-text py-px leading-5 [overflow-wrap:anywhere]'

/** One line: what's wrong and the one button that fixes it; once signed in, what to do next. */
export function NativeChatSignInRow({
  view,
  sentence,
  surface,
  className
}: {
  view: NativeChatSignInNoticeView
  sentence: string
  /** The composer's notice is a card; a transcript row is a plain line in the chat's colors. */
  surface: 'composer' | 'transcript'
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const Icon = view.signedIn ? CircleCheck : AlertCircle
  return (
    <div className={cn('flex min-w-0 items-center gap-2 text-xs', className)}>
      <Icon
        aria-hidden
        className={cn(
          'size-3.5 shrink-0',
          view.signedIn ? 'text-status-success' : 'text-status-warning-foreground'
        )}
      />
      <p
        className={cn(
          TEXT,
          surface === 'composer' ? 'text-foreground' : 'text-chat-foreground-faint'
        )}
      >
        {view.steps ??
          (view.signedIn
            ? t('components.native-chat.signInNotice.signedIn', 'Signed in. Send again.')
            : sentence)}
      </p>
      {view.button && !view.signedIn ? <SignInButton button={view.button} /> : null}
    </div>
  )
}

function SignInButton({
  button,
  size = 'xs'
}: {
  button: NativeChatSignInButton
  size?: 'xs' | 'toolbar'
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size={size}
          variant={size === 'toolbar' ? 'default' : 'outline-strong'}
          disabled={button.busy}
          aria-description={button.description}
          onClick={button.onClick}
        >
          {button.busy ? <LoadingSpinner className="size-3" /> : null}
          {button.label}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{button.description}</TooltipContent>
    </Tooltip>
  )
}

/** A transcript row for a not-signed-in failure: plain when the composer's notice owns Sign in. */
export function NativeChatTranscriptSignInNotice({
  agentName,
  account,
  rowId,
  sent = false,
  kept = false,
  fallback,
  details,
  className
}: {
  agentName: string | undefined
  account: AgentSessionAccountKind | undefined
  /** The transcript row that reports the failure; a later successful turn resolved it. */
  rowId?: string
  /** The row reports a message that wasn't sent; a start failure never sent one. */
  sent?: boolean
  kept?: boolean
  /** Today's row, kept where this chat has no Sign in, since its sentence says how. */
  fallback: (resolved: boolean) => React.ReactNode
  /** The provider's own words. */
  details?: NativeChatDetailsParts | null
  className?: string
}): React.ReactNode {
  const t = useTranslate()
  const chatSetup = useNativeChatHostSetupView()
  const agent = agentName ?? sayAgentSessionFailureTranslated('theAgent')
  // A resolved failure is history, and the composer's Sign in already fixes a current one.
  const settled = chatSetup?.signInInComposer || isNativeChatFailureRowResolved(chatSetup, rowId)
  const setup = useNativeChatFailedTurnSetup(chatSetup, {
    rowId,
    account,
    settled,
    sent
  })
  const disclosure = details ? (
    <NativeChatDetailsDisclosure
      summary={t('components.native-chat.notices.details', 'Details')}
      trail={details.trail}
      revealChevronOnHover
    >
      {details.body}
    </NativeChatDetailsDisclosure>
  ) : null
  if (kept && !settled) {
    if (!chatSetup?.keptRow || chatSetup.keptRow.itemId !== rowId) {
      return fallback(false)
    }
    if (chatSetup.host?.kind === 'environment') {
      return (
        <RemoteKeptSignIn
          key={rowId}
          owner={chatSetup.host}
          row={chatSetup.keptRow}
          fallback={fallback}
          details={disclosure}
        />
      )
    }
  }
  const plain = settled || setup === undefined
  const view = plain
    ? null
    : nativeChatSignInNoticeView({ kind: 'notSignedIn', agent, account, setup }, t)
  if (!plain && !view) {
    // Its button reads the setup from context, so it too acts on this row's account.
    return (
      <NativeChatHostSetupContext value={setup ?? null}>
        {fallback(false)}
      </NativeChatHostSetupContext>
    )
  }
  if (view && !sent) {
    const sentence = nativeChatNotSignedInSentence(agent, t, setup)
    return (
      <NativeChatNoticeCard
        tone={view.signedIn ? 'success' : 'warning'}
        words={
          view.signedIn
            ? (view.steps ??
              t('components.native-chat.signInNotice.signedIn', 'Signed in. Send again.'))
            : view.steps
              ? { title: nativeChatNoticeTitle(sentence), detail: view.steps }
              : sentence
        }
        action={
          view.button && !view.signedIn ? (
            <SignInButton button={view.button} size="toolbar" />
          ) : null
        }
        details={details}
      />
    )
  }
  return (
    <div className={cn('min-w-0 space-y-2', className)}>
      {view ? (
        <NativeChatSignInRow
          view={view}
          sentence={nativeChatNotSignedInSentence(agent, t, setup)}
          surface="transcript"
        />
      ) : (
        <div className="flex min-w-0 items-center gap-2 text-xs text-chat-foreground-faint">
          <AlertCircle aria-hidden className="size-3.5 shrink-0" />
          <p className={TEXT}>
            {sent
              ? t(
                  'components.native-chat.signInNotice.notSent',
                  "Not sent: {{agent}} isn't signed in.",
                  { agent }
                )
              : nativeChatNotSignedInSentence(agent, t)}
          </p>
        </div>
      )}
      {disclosure}
    </div>
  )
}

function showSignInFailure(error: unknown): void {
  if (!isClaudeAccountCancellation(error)) {
    toast.error(errorMessage(error))
  }
}

function RemoteKeptSignIn({
  owner,
  row,
  fallback,
  details
}: {
  owner: Parameters<typeof signInKeptChat>[0]
  row: { sessionId: string; itemId: string }
  fallback: (resolved: boolean) => React.ReactNode
  details: React.ReactNode
}) {
  const t = useTranslate()
  const [signedIn, setSignedIn] = useState(false)
  const kept = { provider: 'claude-kept' as const, ...row }
  const signingIn = useSyncExternalStore(subscribeHostAccountSignIns, () =>
    keptSignInRunning(owner, kept)
  )
  const supported = useSupportsHostSignIn(owner.environmentId)
  const hostLabel = useStructuredAgentSessionHostPlace(owner)
  if (!supported && !signingIn) {
    return fallback(false)
  }
  const agent = 'Claude'
  const signIn = () => {
    void signInKeptChat(owner, kept).then(() => setSignedIn(true), showSignInFailure)
  }
  const setup = { host: owner, hostLabel, install: null, signIn: { signingIn, signedIn, signIn } }
  const view = nativeChatSignInNoticeView({ kind: 'notSignedIn', agent, setup }, t)
  const sentence = nativeChatNotSignedInSentence(agent, t, setup)
  return (
    <div className="min-w-0 space-y-2">
      {view ? <NativeChatSignInRow view={view} sentence={sentence} surface="transcript" /> : null}
      {signingIn ? (
        <HostAccountSignInPrompt owner={owner} provider="claude" hostLabel={hostLabel} />
      ) : null}
      {details}
    </div>
  )
}

function useSupportsHostSignIn(id: string | null) {
  return useRuntimeHostStatusViewSelector(id, (entry) =>
    lastVerifiedRuntimeStatus(entry)?.capabilities?.includes(
      MOBILE_HOST_ACCOUNT_SIGN_IN_RUNTIME_CAPABILITY
    )
  )
}

export function useSavedHostSignIn(
  owner: Parameters<typeof signInKeptChat>[0] | null,
  accountId: string | null,
  hostLabel: string
) {
  const supported = useSupportsHostSignIn(owner?.environmentId ?? null)
  const signingIn = useSyncExternalStore(
    subscribeHostAccountSignIns,
    () => !!owner && !!accountId && hasHostAccountSignIn(owner, 'claude', accountId)
  )
  if (!owner || !accountId || !supported) {
    return null
  }
  const signIn = () => {
    void signInClaudeAccountOnHost(owner, accountId).catch(showSignInFailure)
  }
  const prompt = signingIn ? (
    <HostAccountSignInPrompt owner={owner} provider="claude" hostLabel={hostLabel} />
  ) : null
  return { signingIn, signIn, prompt }
}
