// @protected-copy scope=file
import { useId } from 'react'
import { Trans } from 'react-i18next'
import {
  AccountDeletionSubmitFailureNotice,
  type AccountDeletionSubmitFailure
} from '@/components/settings/advanced/account-deletion/DeleteAccountErrorNotices'
import { Input } from '@/components/ui/input'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { recomputeOn } from '@/lib/recompute-on'

export const DELETE_ACCOUNT_FORM_ID = 'orca-delete-account-form'

/** The person types the account's email; the dialog's Delete button submits this form. */
export function DeleteAccountConfirmForm({
  email,
  typedEmail,
  onTypedEmailChange,
  disabled,
  submitFailure,
  onConfirm
}: {
  email: string
  typedEmail: string
  onTypedEmailChange: (typedEmail: string) => void
  disabled: boolean
  submitFailure: AccountDeletionSubmitFailure | null
  onConfirm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const emailInputId = useId()
  return (
    <form
      id={DELETE_ACCOUNT_FORM_ID}
      className="space-y-3.5"
      onSubmit={(event) => {
        event.preventDefault()
        onConfirm()
      }}
    >
      <p className="text-xs text-muted-foreground">
        {t('settings.deleteAccount.localDataStays', 'Projects and files on this computer stay.')}
      </p>
      <div className="space-y-2">
        <label
          htmlFor={emailInputId}
          className="block text-[13px] leading-[18px] text-muted-foreground"
        >
          <Trans
            i18n={i18n}
            i18nKey="settings.deleteAccount.confirmEmailLabel"
            defaults="Type <email>{{email}}</email> to confirm"
            // Trans does not notice a language change by itself.
            values={recomputeOn([t], () => ({ email }))}
            components={{ email: <span className="font-medium text-foreground" /> }}
          />
        </label>
        <Input
          id={emailInputId}
          autoComplete="off"
          spellCheck={false}
          autoFocus
          placeholder={email}
          value={typedEmail}
          disabled={disabled}
          onChange={(event) => onTypedEmailChange(event.target.value)}
        />
      </div>
      {submitFailure ? <AccountDeletionSubmitFailureNotice failure={submitFailure} /> : null}
    </form>
  )
}
