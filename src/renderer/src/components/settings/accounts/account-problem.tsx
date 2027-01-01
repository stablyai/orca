import { useTranslate } from '@/i18n/use-translate'
import { CopyTextButton } from '@/components/clipboard/CopyTextButton'
import { Button } from '../../ui/button'
import { LoadingSpinner } from '../../ui/LoadingSpinner'
import { Popover, PopoverContent, PopoverTrigger } from '../../ui/popover'
import { useTrackAccountAction } from './account-action-telemetry'
import { AccountTextTooltip } from './account-cut-text'

/** Why an account can't be used right now, one sentence per line, and the command that fixes it. */
export type AccountProblem = { lines: string[]; command?: string }

export function AccountProblemText({ lines, command }: AccountProblem): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="w-72 max-w-full space-y-1.5 p-3 text-xs [overflow-wrap:anywhere]">
      {lines.map((line, index) => (
        <p key={line} className={index > 0 ? 'text-muted-foreground' : undefined}>
          {line}
        </p>
      ))}
      {command ? (
        <div className="flex items-center gap-1.5 rounded-md border border-border bg-muted/40 py-1 pr-1 pl-2.5">
          <code className="min-w-0 flex-1 select-text font-mono">{command}</code>
          <CopyTextButton
            text={command}
            label={t(
              'auto.components.settings.OrchestrationSkillPromptDialog.f08d45293d',
              'Copy command'
            )}
          />
        </div>
      ) : null}
    </div>
  )
}

type SignInAgain = { identity: string; problem: AccountProblem }

/** The one sign of a signed-out account and its fix; the reason is its tooltip. */
export function SignInAgainButton({
  identity,
  problem,
  pending = false,
  disabled = false,
  onSignIn
}: SignInAgain & {
  pending?: boolean
  disabled?: boolean
  onSignIn: () => void
}): React.JSX.Element {
  const label = useTranslate()('accounts.codex.signInAgain', 'Sign in again')
  const trackAction = useTrackAccountAction()
  return (
    <AccountTextTooltip text={problem.lines[0]}>
      <Button
        type="button"
        size="toolbar"
        variant="outline"
        aria-label={`${label} · ${identity}`}
        disabled={disabled}
        onClick={(event) => {
          event.stopPropagation()
          trackAction('sign_in_again')
          onSignIn()
        }}
      >
        {pending ? <LoadingSpinner className="size-3.5" /> : null}
        {label}
      </Button>
    </AccountTextTooltip>
  )
}

/** The same button for a login Orca can't renew itself: it opens what to do. */
export function SignInStepsButton({ identity, problem }: SignInAgain): React.JSX.Element {
  const label = useTranslate()('accounts.codex.signInAgain', 'Sign in again')
  const trackAction = useTrackAccountAction()
  return (
    <Popover onOpenChange={(open) => open && trackAction('sign_in_again')}>
      <AccountTextTooltip text={problem.lines[0]}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            size="toolbar"
            variant="outline"
            aria-label={`${label} · ${identity}`}
          >
            {label}
          </Button>
        </PopoverTrigger>
      </AccountTextTooltip>
      <PopoverContent
        tone="panel"
        align="end"
        collisionPadding={8}
        aria-label={identity}
        className="w-auto max-w-[calc(100vw-1rem)]"
      >
        <AccountProblemText {...problem} />
      </PopoverContent>
    </Popover>
  )
}
