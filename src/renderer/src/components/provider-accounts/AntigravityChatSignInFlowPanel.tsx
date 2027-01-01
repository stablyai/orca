import { useId, useState } from 'react'
import { X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { LoadingSpinner } from '../ui/LoadingSpinner'
import { Button } from '../ui/button'
import { Input } from '../ui/input'
import type { AntigravityChatSignInControls } from './use-antigravity-chat-sign-in'

/** This client's running sign-in: its status with a quiet Cancel, then one box for what Google
 *  shows after sign-in, with the link to copy should the browser not have opened. */
export function AntigravityChatSignInFlowPanel({
  signIn,
  title,
  autoFocus = true
}: {
  signIn: AntigravityChatSignInControls
  title: React.ReactNode
  autoFocus?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const verifying = signIn.flow?.phase === 'verifying'
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          {title}
          <div className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
            <p role="status" aria-live="polite" className="flex min-w-0 items-center gap-1.5">
              {/* Once the link is out, the next step is the user's, so nothing spins. */}
              {signIn.url ? null : <LoadingSpinner className="size-3 shrink-0" />}
              <span className="min-w-0 break-words">{signIn.line}</span>
            </p>
            {signIn.url ? (
              <Button
                type="button"
                variant="link-underlined"
                size="inlineText"
                onClick={() => void signIn.copy.copyText()}
              >
                {signIn.copy.status === 'copied'
                  ? t('accounts.antigravity.chatCopied', 'Copied')
                  : t('accounts.antigravity.chatCopySignInLink', 'Copy the sign-in link')}
              </Button>
            ) : null}
          </div>
        </div>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          disabled={signIn.pending}
          aria-label={t('accounts.antigravity.chatCancelSignIn', 'Cancel sign-in')}
          title={t('accounts.antigravity.chatCancelSignIn', 'Cancel sign-in')}
          onClick={signIn.cancel}
        >
          <X className="size-3.5" />
        </Button>
      </div>
      {signIn.url || verifying ? (
        <PastedCodeForm signIn={signIn} verifying={verifying} autoFocus={autoFocus} />
      ) : null}
    </div>
  )
}

const GOOGLE_CODE = /^4\/[\w-]{20,}$/

/** agy reads its sign-in back from what Google shows: the code, or the address of that page. */
export function PastedCodeForm({
  signIn,
  verifying,
  autoFocus = true,
  inDialog = false
}: {
  signIn: AntigravityChatSignInControls
  verifying: boolean
  /** The main control of Settings' sign-in dialog, rather than one line of a strip. */
  inDialog?: boolean
  autoFocus?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [pasted, setPasted] = useState('')
  const [refusal, setRefusal] = useState<string | null>(null)
  const inputId = useId()
  const answer = pasted.trim()
  const busy = verifying || signIn.pending || !signIn.url
  const refused =
    refusal === null ? null : (
      <p role="alert" className="text-xs text-destructive">
        {refusal}
      </p>
    )
  const codeInput = (
    <Input
      id={inputId}
      type="text"
      autoFocus={autoFocus}
      autoComplete="off"
      spellCheck={false}
      maxLength={16_384}
      surface={inDialog ? 'background' : 'default'}
      className={inDialog ? 'h-11' : 'h-8 min-w-0'}
      placeholder={inDialog ? '4/0…' : t('accounts.antigravity.chatPasteCode', 'Paste the code')}
      aria-label={t(
        'accounts.antigravity.chatPasteCodeLabel',
        "The code Google shows after you sign in, or that page's address"
      )}
      aria-invalid={refusal !== null}
      value={pasted}
      disabled={busy}
      onKeyDown={(event) => {
        // A dialog closes, and cancels, on its own Escape.
        if (event.key === 'Escape' && !inDialog) {
          event.preventDefault()
          event.stopPropagation()
          if (!signIn.pending) {
            signIn.cancel()
          }
        }
      }}
      onPaste={(event) => {
        const code = event.clipboardData.getData('text').trim()
        // Nothing is left to check in a whole Google code, so it needs no second step.
        const { selectionStart, selectionEnd, value } = event.currentTarget
        const replacesAll = selectionStart === 0 && selectionEnd === value.length
        if (!busy && replacesAll && GOOGLE_CODE.test(code)) {
          event.preventDefault()
          setPasted(code)
          setRefusal(null)
          signIn.send(code, setRefusal)
        }
      }}
      onChange={(event) => {
        setPasted(event.target.value)
        setRefusal(null)
      }}
    />
  )
  return (
    <form
      noValidate
      className="space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault()
        if (answer && !busy) {
          signIn.send(answer, setRefusal)
        }
      }}
    >
      <div className={inDialog ? undefined : 'flex items-center gap-2'}>
        {inDialog ? (
          // Opens above Continue, which takes the place of the button that led here.
          <div className="grid grid-rows-[1fr] transition-[grid-template-rows,opacity] duration-200 ease-out motion-reduce:transition-none starting:grid-rows-[0fr] starting:opacity-0">
            <div className="min-h-0 space-y-2 overflow-clip pb-3 [overflow-clip-margin:6px]">
              {codeInput}
              {refused}
            </div>
          </div>
        ) : (
          codeInput
        )}
        <Button
          type="submit"
          size={inDialog ? 'lg' : 'sm'}
          variant={inDialog ? 'composer-primary' : 'outline-strong'}
          className={inDialog ? 'h-11 w-full' : 'min-w-20'}
          disabled={busy || !answer}
        >
          {verifying || (signIn.pending && signIn.url) ? (
            <LoadingSpinner className="size-3.5" />
          ) : (
            t('accounts.antigravity.chatContinue', 'Continue')
          )}
        </Button>
      </div>
      {inDialog ? null : refused}
    </form>
  )
}
