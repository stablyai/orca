import { LogIn } from 'lucide-react'
import type { Translate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { LoadingSpinner } from '../../ui/LoadingSpinner'
import {
  AccountRowMoreMenu,
  type AccountRowMenuItems,
  type AccountRowSignIn
} from './account-row-more-menu'

export function AccountRowActions({
  identity,
  signIn,
  copySignInLink,
  menu,
  t
}: {
  identity: string
  signIn: AccountRowSignIn
  /** Absent where Claude's sign-in link cannot be copied. */
  copySignInLink?: { disabled: boolean; onCopyLink: () => void }
  menu: AccountRowMenuItems
  t: Translate
}): React.JSX.Element {
  const signInLabel = t('accounts.codex.signInAgain', 'Sign in again')
  return (
    <>
      {signIn.required ? (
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
          {signIn.pending ? (
            <LoadingSpinner className="size-3.5" />
          ) : (
            <LogIn className="@max-[250px]:hidden" />
          )}
          {signInLabel}
        </Button>
      ) : null}
      <AccountRowMoreMenu
        {...menu}
        t={t}
        signInAgain={
          signIn.required
            ? undefined
            : {
                label: signInLabel,
                disabled: signIn.disabled,
                pending: signIn.pending,
                onSignInAgain: signIn.onSignIn
              }
        }
        copySignInLink={copySignInLink}
      />
    </>
  )
}
