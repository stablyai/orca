import { useId, useState, type Ref } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { getClaudeAccountErrorDescription } from '@/lib/provider-accounts/provider-account-action-errors'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'

// Claude keeps waiting, without failing, on a code missing either side of its `#`.
const COMPLETE_CODE = /^[^\s#]+#[^\s#]+$/

export function ClaudePastedCodeForm({
  inputRef,
  verifying,
  onSubmitting,
  onSubmitFailed,
  onCancel
}: {
  inputRef?: Ref<HTMLInputElement>
  verifying: boolean
  onSubmitting: () => void
  onSubmitFailed: () => void
  onCancel: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [pasted, setPasted] = useState('')
  const [pending, setPending] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const inputId = useId()
  const answer = pasted.trim()
  const busy = verifying || pending
  return (
    <form
      noValidate
      className="min-w-0 space-y-1.5 @min-[26rem]/sign-in:w-60"
      onSubmit={(event) => {
        event.preventDefault()
        if (!answer || busy) {
          return
        }
        if (!COMPLETE_CODE.test(answer)) {
          setRefusal(
            t(
              'accounts.directory.claudeCodeIncomplete',
              'That is not the full code. Copy all of it, including the # in the middle.'
            )
          )
          return
        }
        setPending(true)
        setRefusal(null)
        onSubmitting()
        void window.api.claudeAccounts
          .submitPendingLoginCode({ code: answer })
          .catch((error: unknown) => {
            onSubmitFailed()
            setRefusal(getClaudeAccountErrorDescription(error))
          })
          .finally(() => setPending(false))
      }}
    >
      <div className="flex items-center gap-2">
        <Input
          id={inputId}
          type="text"
          ref={inputRef}
          autoComplete="off"
          spellCheck={false}
          maxLength={4_096}
          surface="background"
          density="row"
          className="h-8 min-w-0"
          placeholder={t('accounts.antigravity.chatPasteCode', 'Paste the code')}
          aria-label={t(
            'accounts.hostSignIn.pasteCodeHelp',
            'After you sign in, the page shows a code. Paste it here.'
          )}
          aria-invalid={refusal !== null}
          value={pasted}
          disabled={busy}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              event.preventDefault()
              event.stopPropagation()
              if (!pending) {
                onCancel()
              }
            }
          }}
          onChange={(event) => {
            setPasted(event.target.value)
            setRefusal(null)
          }}
        />
        <Button
          type="submit"
          size="menu"
          variant="outline-strong"
          className="min-w-20"
          disabled={busy || !answer}
        >
          {busy ? (
            <LoadingSpinner className="size-3.5" />
          ) : (
            t('accounts.hostSignIn.continue', 'Continue')
          )}
        </Button>
      </div>
      {refusal !== null ? (
        <p role="alert" className="text-xs text-destructive">
          {refusal}
        </p>
      ) : null}
    </form>
  )
}
