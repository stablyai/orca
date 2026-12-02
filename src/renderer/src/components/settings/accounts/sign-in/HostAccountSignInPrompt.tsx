import { useId, useState, useSyncExternalStore } from 'react'
import { Check, Copy, ExternalLink, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { openSignInHttpLink } from '@/lib/browser/navigation/app-http-link-open'
import { useClipboardTextCopyFeedback } from '@/hooks/clipboard/use-clipboard-text-copy-feedback'
import {
  cancelHostAccountSignIn,
  hasHostAccountSignIn,
  readHostAccountSignIn,
  submitHostAccountSignInCode,
  subscribeHostAccountSignIns
} from '@/runtime/provider-accounts/sign-in/runtime-host-account-sign-in-client'
import {
  isHostAccountSignInPage,
  type HostAccountSignInProvider
} from '../../../../../../shared/agent-accounts/host-account-sign-in-types'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { Button } from '../../../ui/button'
import { showHostCancelFailure } from './account-add-cancel-target'
import { Input } from '../../../ui/input'

function CopyButton(props: { text: string; label: string }): React.JSX.Element {
  const t = useTranslate()
  const { copyText, status } = useClipboardTextCopyFeedback(props.text)
  return (
    <Button variant="outline" size="xs" onClick={() => void copyText()}>
      {status === 'copied' ? <Check /> : <Copy />}
      {status === 'copied'
        ? t('accounts.hostSignIn.copied', 'Copied')
        : status === 'failed'
          ? t('accounts.hostSignIn.copyFailed', 'Could not copy')
          : props.label}
    </Button>
  )
}

function PastedCodeForm(props: {
  owner: RuntimeClientTarget
  provider: HostAccountSignInProvider
}): React.JSX.Element {
  const t = useTranslate()
  const [code, setCode] = useState('')
  const [pending, setPending] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const helpId = useId()
  const trimmed = code.trim()
  return (
    <form
      className="space-y-1"
      onSubmit={(event) => {
        event.preventDefault()
        if (!trimmed || pending) {
          return
        }
        setPending(true)
        void submitHostAccountSignInCode(props.owner, props.provider, trimmed)
          .catch((error: unknown) =>
            setRefusal(error instanceof Error ? error.message : String(error))
          )
          .finally(() => setPending(false))
      }}
    >
      <p id={helpId} className="text-xs text-muted-foreground">
        {t(
          'accounts.hostSignIn.pasteCodeHelp',
          'After you sign in, the page shows a code. Paste it here.'
        )}
      </p>
      <div className="flex items-center gap-2">
        <Input
          autoComplete="off"
          spellCheck={false}
          maxLength={4_096}
          aria-labelledby={helpId}
          aria-invalid={refusal !== null}
          value={code}
          disabled={pending}
          onChange={(event) => {
            setCode(event.target.value)
            setRefusal(null)
          }}
        />
        <Button type="submit" size="sm" variant="outline" disabled={pending || !trimmed}>
          {t('accounts.hostSignIn.continue', 'Continue')}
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

export function HostAccountSignInPrompt(props: {
  owner: RuntimeClientTarget
  provider: HostAccountSignInProvider
  hostLabel: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const read = () => readHostAccountSignIn(props.owner, props.provider)
  const status = useSyncExternalStore(subscribeHostAccountSignIns, read, read)
  const readRunning = () => hasHostAccountSignIn(props.owner, props.provider)
  const running = useSyncExternalStore(subscribeHostAccountSignIns, readRunning, readRunning)
  if (!running) {
    return null
  }
  const prompt = status?.phase === 'waiting' ? status.prompt : undefined
  const url = prompt && isHostAccountSignInPage(props.provider, prompt.url) ? prompt.url : null
  return (
    <div className="space-y-2 rounded-md border border-border/70 bg-muted/30 px-3 py-2">
      <div className="flex items-start justify-between gap-2">
        <p role="status" className="text-xs text-muted-foreground">
          {!status || status.phase === 'starting'
            ? t('accounts.hostSignIn.starting', 'Starting sign-in on {{host}}…', {
                host: props.hostLabel
              })
            : status.phase === 'verifying'
              ? t('accounts.hostSignIn.verifying', 'Finishing sign-in on {{host}}…', {
                  host: props.hostLabel
                })
              : t(
                  'accounts.hostSignIn.waiting',
                  'Open this page on this device and sign in. The account is saved on {{host}}.',
                  { host: props.hostLabel }
                )}
        </p>
        {/* Keep the prompt bound to its server across Settings reopenings. */}
        <Button
          variant="ghost"
          size="xs"
          onClick={() =>
            void cancelHostAccountSignIn(props.owner, props.provider).catch(showHostCancelFailure)
          }
          className="gap-1.5"
        >
          <X />
          {t('accounts.hostSignIn.cancel', 'Cancel')}
        </Button>
      </div>
      {url ? (
        <div className="flex items-center gap-2">
          <span className="min-w-0 flex-1 truncate rounded bg-muted px-1.5 py-1 font-mono text-[11px] text-foreground/80">
            {url}
          </span>
          <CopyButton text={url} label={t('accounts.hostSignIn.copyLink', 'Copy link')} />
          <Button variant="ghost" size="xs" onClick={() => openSignInHttpLink(url)}>
            <ExternalLink />
            {t('accounts.hostSignIn.open', 'Open')}
          </Button>
        </div>
      ) : null}
      {url && prompt?.userCode ? (
        <div className="flex items-center gap-2">
          <span className="text-xs text-muted-foreground">
            {t('accounts.hostSignIn.enterCode', 'Enter this code on that page:')}
          </span>
          <span className="rounded bg-muted px-1.5 py-1 font-mono text-xs text-foreground">
            {prompt.userCode}
          </span>
          <CopyButton
            text={prompt.userCode}
            label={t('accounts.hostSignIn.copyCode', 'Copy code')}
          />
        </div>
      ) : null}
      {url && status && prompt?.needsCode ? (
        // Remount by flow/owner so typed codes cannot cross server sign-ins.
        <PastedCodeForm
          key={`${props.owner.kind === 'environment' ? props.owner.environmentId : ''}:${status.flowId}`}
          owner={props.owner}
          provider={props.provider}
        />
      ) : null}
    </div>
  )
}
