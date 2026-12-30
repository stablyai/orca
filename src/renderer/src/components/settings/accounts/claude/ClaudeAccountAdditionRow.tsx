import { useRef } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  revealAccountAdditionCodeForm,
  setAccountAdditionVerifyingCode,
  type useAccountAddition
} from '../sign-in/account-add-cancel-target'
import { AccountSignInRow } from '../sign-in/AccountSignInRow'
import { ClaudePastedCodeForm } from './ClaudePastedCodeForm'

export function ClaudeAccountAdditionRow({
  addition,
  title,
  onCancel
}: {
  addition: NonNullable<ReturnType<typeof useAccountAddition>>
  title: string
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const codeInputRef = useRef<HTMLInputElement>(null)
  const { codeUrl, verifyingCode } = addition
  const openUrl = addition.url ?? (addition.browserUrlMissing ? codeUrl : null)
  const revealCodeForm = () => revealAccountAdditionCodeForm('claude')
  return (
    <AccountSignInRow
      title={title}
      url={openUrl}
      copyUrl={codeUrl ?? openUrl}
      verifying={verifyingCode}
      onCancel={onCancel}
      onLinkCopied={codeUrl ? revealCodeForm : undefined}
      onLinkUsed={() => {
        if (codeUrl && openUrl === codeUrl) {
          revealCodeForm()
        }
        requestAnimationFrame(() => codeInputRef.current?.focus())
      }}
      codeStepTitle={t('accounts.directory.claudeCode', 'Enter the code from Claude')}
      codeForm={
        addition.showCodeForm && codeUrl ? (
          <ClaudePastedCodeForm
            inputRef={codeInputRef}
            verifying={verifyingCode}
            onSubmitting={() => setAccountAdditionVerifyingCode('claude', true)}
            onSubmitFailed={() => setAccountAdditionVerifyingCode('claude', false)}
            onCancel={onCancel}
          />
        ) : undefined
      }
    />
  )
}
