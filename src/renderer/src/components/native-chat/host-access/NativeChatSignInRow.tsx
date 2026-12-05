import { AlertCircle, CircleCheck } from 'lucide-react'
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
  nativeChatNotSignedInSentence,
  nativeChatSignInNoticeView,
  type NativeChatSignInButton,
  type NativeChatSignInNoticeView
} from './native-chat-sign-in-notice'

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
  const button = view.button && !view.signedIn ? view.button : null
  // Icon and button sit on the first line when the text wraps; a single line looks as centered.
  return (
    <div className={cn('flex min-w-0 items-start gap-2 text-xs', className)}>
      <span className={cn('flex shrink-0 items-center', button ? 'h-6' : 'h-[22px]')}>
        <Icon
          aria-hidden
          className={cn(
            'size-3.5',
            view.signedIn ? 'text-status-success' : 'text-status-warning-foreground'
          )}
        />
      </span>
      <p
        className={cn(
          TEXT,
          button && 'py-0.5',
          surface === 'composer' ? 'text-foreground' : 'text-chat-foreground-faint'
        )}
      >
        {view.signedIn
          ? t('components.native-chat.signInNotice.signedIn', 'Signed in. Send again.')
          : (view.steps ?? sentence)}
      </p>
      {button ? <SignInButton button={button} /> : null}
    </div>
  )
}

function SignInButton({ button }: { button: NativeChatSignInButton }): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          size="xs"
          variant="outline-strong"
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
  const agent = agentName ?? sayAgentSessionFailureTranslated('theAgent')
  // A resolved failure is history, and the composer's Sign in already fixes a current one.
  const plain = setup?.signInInComposer || isNativeChatFailureRowResolved(setup, rowId)
  const view = plain
    ? null
    : nativeChatSignInNoticeView({ kind: 'notSignedIn', agent, account, setup }, t)
  if (!plain && !view) {
    return fallback(false)
  }
  return (
    <div className={cn('min-w-0 space-y-2', className)}>
      {view ? (
        <NativeChatSignInRow
          view={view}
          sentence={nativeChatNotSignedInSentence(agent, t)}
          surface="transcript"
        />
      ) : (
        <NativeChatSettledNoticeLine
          sentence={
            sent
              ? t(
                  'components.native-chat.signInNotice.notSent',
                  "Not sent: {{agent}} isn't signed in.",
                  { agent }
                )
              : nativeChatNotSignedInSentence(agent, t)
          }
        />
      )}
      {details}
    </div>
  )
}

/** A failure a later turn resolved, or one fixed elsewhere: its words stay, muted, with no warning
 *  and nothing to press. The icon sits on the first line when the words wrap. */
export function NativeChatSettledNoticeLine({
  sentence,
  className
}: {
  sentence: string
  className?: string
}): React.JSX.Element {
  return (
    <div
      className={cn('flex min-w-0 items-start gap-2 text-xs text-chat-foreground-faint', className)}
    >
      <span className="flex h-[22px] shrink-0 items-center">
        <AlertCircle aria-hidden className="size-3.5" />
      </span>
      <p className={TEXT}>{sentence}</p>
    </div>
  )
}
