import { LogIn } from 'lucide-react'
import type { Translate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { ButtonGroup } from '../../../ui/button-group'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'
import {
  AccountRowMoreMenu,
  type AccountRowMenuItems,
  type AccountRowSignIn
} from '../account-row-more-menu'
import { ClaudeSignInLinkMenu } from './claude-sign-in-link-menu'

export function ClaudeAccountRowActions({
  identity,
  signIn,
  signInLink,
  menu,
  t
}: {
  identity: string
  signIn: AccountRowSignIn & { hidden?: boolean }
  /** Absent where Claude's sign-in link cannot be copied. */
  signInLink?: { disabled: boolean; onCopyLink: () => void }
  menu: AccountRowMenuItems
  t: Translate
}): React.JSX.Element {
  const signInLabel = t('accounts.claude.signInAgain', 'Sign in again')
  const signInButton = (
    <Button
      type="button"
      size="toolbar"
      variant="outline"
      aria-label={`${signInLabel} · ${identity}`}
      disabled={signIn.disabled}
      onClick={(event) => {
        event.stopPropagation()
        signIn.onSignIn()
      }}
    >
      {signIn.pending ? <LoadingSpinner className="size-3.5" /> : <LogIn />}
      {signInLabel}
    </Button>
  )
  return (
    <>
      {signIn.required ? (
        signInLink ? (
          <ButtonGroup>
            {signInButton}
            <ClaudeSignInLinkMenu
              variant="outline"
              className="size-7"
              disabled={signInLink.disabled}
              onCopyLink={signInLink.onCopyLink}
            />
          </ButtonGroup>
        ) : (
          signInButton
        )
      ) : null}
      <AccountRowMoreMenu
        {...menu}
        t={t}
        signInAgain={
          signIn.required || signIn.hidden
            ? undefined
            : {
                label: signInLabel,
                disabled: signIn.disabled,
                pending: signIn.pending,
                onSignInAgain: signIn.onSignIn
              }
        }
        copySignInLink={signIn.required ? undefined : signInLink}
      />
    </>
  )
}
