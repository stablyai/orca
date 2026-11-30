import { useEffect, useId, useRef } from 'react'
import { AlertCircle } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { AgentSessionAccountKind } from '../../../../../shared/agent-session/failures/agent-session-availability'
import { sayAgentSessionFailureTranslated } from '../messages/notices/agent-session-failure-words-text'
import {
  isNativeChatFailureRowResolved,
  useNativeChatHostSetupView
} from './native-chat-host-setup'
import {
  nativeChatFinishSignInCardTitle,
  nativeChatNotSignedInSentence,
  nativeChatSignInNoticeView,
  type NativeChatSignInButton,
  type NativeChatSignInNoticeView
} from './native-chat-sign-in-notice'

const TEXT = 'min-w-0 flex-1 select-text py-px leading-5 [overflow-wrap:anywhere]'

/** One line: what's wrong and the one button that fixes it (PR 3a neutral unconfirmed path only). */
export function NativeChatSignInRow({
  view,
  sentence,
  agentName,
  surface,
  onSignInFocus,
  className
}: {
  view: NativeChatSignInNoticeView
  sentence: string
  agentName?: string
  /** The composer's notice is a card; a transcript row is a plain line in the chat's colors. */
  surface: 'composer' | 'transcript'
  onSignInFocus?: (target: EventTarget | null) => void
  className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const agent = agentName ?? sayAgentSessionFailureTranslated('theAgent')
  const line = view.unconfirmed
    ? nativeChatFinishSignInCardTitle(agent, t)
    : (view.steps ?? sentence)
  return (
    <div className={cn('flex min-w-0 items-center gap-2 text-xs', className)}>
      <AlertCircle aria-hidden className="size-3.5 shrink-0 text-status-warning-foreground" />
      <p
        className={cn(
          TEXT,
          surface === 'composer' ? 'text-foreground' : 'text-chat-foreground-faint'
        )}
      >
        {line}
      </p>
      {view.button ? <SignInButton button={view.button} onFocus={onSignInFocus} /> : null}
    </div>
  )
}

function SignInButton({
  button,
  onFocus
}: {
  button: NativeChatSignInButton
  onFocus?: (target: EventTarget | null) => void
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="xs"
          variant="outline-strong"
          data-native-chat-inline-sign-in=""
          disabled={button.busy}
          aria-description={button.description}
          onFocus={(event) => onFocus?.(event.target)}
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

/** A transcript row for a not-signed-in failure: registers with the pane's two-surface visibility
 *  store so Sign in shows here ONLY when this row is fully contained and owns Sign in. */
export function NativeChatTranscriptSignInNotice({
  agentName,
  account,
  rowId,
  sent = false,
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
  /** Today's row, kept where this chat has no Sign in, since its sentence says how. */
  fallback: (resolved: boolean) => React.ReactNode
  /** The provider's own words, under the line. */
  details?: React.ReactNode
  className?: string
}): React.ReactNode {
  const t = useTranslate()
  const setup = useNativeChatHostSetupView()
  const fallbackId = useId()
  const surfaceKey = rowId ?? fallbackId
  const rowRef = useRef<HTMLDivElement>(null)
  const agent = agentName ?? sayAgentSessionFailureTranslated('theAgent')
  const resolved = isNativeChatFailureRowResolved(setup, rowId)
  const candidateView = resolved
    ? null
    : nativeChatSignInNoticeView({ kind: 'notSignedIn', agent, account, setup }, t)
  const canOwnSignIn = Boolean(candidateView && !setup?.signInInComposer)
  const visibilityStore = setup?.signInVisibility

  useEffect(() => {
    const element = rowRef.current
    if (!canOwnSignIn || !visibilityStore || !element) {
      return undefined
    }
    return visibilityStore.observeTranscriptRow(surfaceKey, element)
  }, [canOwnSignIn, visibilityStore, surfaceKey])

  // When a visibility store is present, render inline Sign in ONLY when this row is the active owner.
  const ownsSignIn =
    canOwnSignIn &&
    (!visibilityStore ||
      (setup?.signInOwner === 'transcript' && setup.signInOwnerKey === surfaceKey))

  if (!resolved && !setup?.signInInComposer && !candidateView) {
    return fallback(false)
  }
  const onInlineSignInFocus = setup?.onInlineSignInFocus
  return (
    <div
      ref={rowRef}
      data-native-chat-transcript-sign-in={surfaceKey}
      className={cn('min-w-0 space-y-2', className)}
    >
      {ownsSignIn && candidateView ? (
        <NativeChatSignInRow
          view={candidateView}
          sentence={nativeChatNotSignedInSentence(agent, t)}
          agentName={agent}
          surface="transcript"
          onSignInFocus={
            onInlineSignInFocus ? (target) => onInlineSignInFocus(surfaceKey, target) : undefined
          }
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
      {details}
    </div>
  )
}
