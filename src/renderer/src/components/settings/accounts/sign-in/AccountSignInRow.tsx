import { cn } from '@/lib/class-names'
import { useEffect, useRef, type ReactNode } from 'react'
import { openConnectorPageIn } from '@/lib/bots/connectors/connector-page-browser-open'
import {
  connectorBrowserChoices,
  type ConnectorBrowser
} from '@/lib/bots/connectors/connector-page-browser-policy'
import { UserRoundPlus, X } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { ConnectorPageBrowserPicker } from '@/components/bots/connectors/ConnectorPageBrowserPicker'
import { CODEX_OPENED_BROWSER_ITSELF } from '#shared/agent-accounts/codex/codex-auth-errors'
import { copySignInLink } from './copy-sign-in-link'
import type { MissingProgramParts } from './MissingProgramStep'
import { AccountRowActionButton } from '../provider-account-list'

function Step({ children }: { children: ReactNode }) {
  return (
    <span className="flex size-5 shrink-0 items-center justify-center rounded-full border border-border text-xs text-muted-foreground">
      {children}
    </span>
  )
}

export function AccountSignInRow({
  title,
  service,
  url,
  onCancel,
  onLinkUsed,
  codeForm,
  renewal = false,
  program = null,
  verifying = false,
  cancelDisabled = false
}: {
  title: string
  /** Who the browser signs in to: Claude, Codex or Google. */
  service: string
  url: string | null
  onCancel: () => void
  onLinkUsed?: () => void
  codeForm?: ReactNode
  renewal?: boolean
  /** The program this sign-in needs is being fetched first. */
  program?: MissingProgramParts | null
  verifying?: boolean
  cancelDisabled?: boolean
}) {
  const t = useTranslate()
  const row = useRef<HTMLDivElement>(null)
  const gotProgram = useRef(false)
  const gettingProgram = Boolean(program)
  // The pressed button or the installer's terminal goes away with its focus; the sign-in takes it over.
  useEffect(() => {
    if (gettingProgram) {
      gotProgram.current = true
    } else if (url && gotProgram.current) {
      gotProgram.current = false
      if (document.activeElement === document.body) {
        row.current?.querySelector('button')?.focus({ preventScroll: true })
      }
    }
  }, [gettingProgram, url])
  const finishInBrowser =
    url === CODEX_OPENED_BROWSER_ITSELF
      ? t('bots.connectors.finishInBrowser', 'Finish in your browser')
      : null
  // The sentence needs more room beside the button than a bare title does.
  const wideText = !codeForm && !renewal
  const open = (destination: ConnectorBrowser) => {
    if (!url) {
      return
    }
    onLinkUsed?.()
    void openConnectorPageIn(destination, null, url, new AbortController().signal, {
      keepView: true
    })
  }
  return (
    <div
      ref={row}
      data-account-sign-in=""
      className="@container/sign-in mb-3 rounded-lg border border-border bg-muted/30 px-3 py-2.5"
    >
      <div
        className={cn(
          'relative grid items-center gap-x-3 gap-y-2',
          wideText
            ? '@min-[36rem]/sign-in:grid-cols-[minmax(0,1fr)_auto] @min-[36rem]/sign-in:pr-9'
            : '@min-[26rem]/sign-in:grid-cols-[minmax(0,1fr)_auto] @min-[26rem]/sign-in:pr-9'
        )}
      >
        <div
          className={cn(
            'min-w-0 space-y-1 pr-8',
            wideText ? '@min-[36rem]/sign-in:pr-0' : '@min-[26rem]/sign-in:pr-0'
          )}
        >
          <div className={cn('flex items-center gap-2 text-sm font-medium', renewal && 'min-h-8')}>
            {codeForm ? <Step>1</Step> : !renewal && <UserRoundPlus className="size-4 shrink-0" />}
            {title}
          </div>
          {(wideText || finishInBrowser) && (
            <div className="text-xs text-muted-foreground">
              {program?.line ??
                finishInBrowser ??
                t(
                  'accounts.directory.approveAccess',
                  'Orca adds the account after you approve access.'
                )}
            </div>
          )}
        </div>
        {finishInBrowser ? null : (
          <div className="flex min-w-43 items-center gap-2">
            {program?.button ?? (
              <ConnectorPageBrowserPicker
                bot={null}
                service={service}
                label={t('accounts.directory.openBrowser', 'Open browser')}
                choices={connectorBrowserChoices(codeForm ? 'paste' : 'loopback', {
                  hostId: 'local',
                  googleBacked: Boolean(codeForm)
                })}
                size="sm"
                variant="default"
                disabled={!url}
                onChoose={open}
                onCopyLink={() => {
                  if (url) {
                    void copySignInLink(url, t('bots.slack.setup.linkCopied', 'Link copied'))
                  }
                }}
                copyLinkDetail={
                  codeForm
                    ? undefined
                    : t('accounts.directory.copyLinkDetail', 'Open it in another browser.')
                }
                focusAfterChoice={onLinkUsed}
              />
            )}
          </div>
        )}
        <AccountRowActionButton
          className={cn(
            'absolute -right-1 size-8',
            codeForm
              ? '-top-1 @min-[26rem]/sign-in:top-0'
              : wideText
                ? 'top-0 @min-[36rem]/sign-in:top-1/2 @min-[36rem]/sign-in:-translate-y-1/2'
                : 'top-0 @min-[26rem]/sign-in:top-1/2 @min-[26rem]/sign-in:-translate-y-1/2'
          )}
          icon={<X className="size-4" />}
          label={t('accounts.antigravity.chatCancelSignIn', 'Cancel sign-in')}
          disabled={cancelDisabled}
          onClick={onCancel}
        />
        {codeForm && (
          <>
            <div className="flex items-center gap-2 text-sm font-medium">
              <Step>2</Step>
              {t('accounts.directory.googleCode', 'Enter the code from Google')}
            </div>
            {codeForm}
          </>
        )}
      </div>
      <span role="status" className="sr-only">
        {program
          ? program.spoken
          : verifying
            ? t('accounts.antigravity.chatVerifying', 'Finishing sign-in…')
            : !url
              ? t('accounts.antigravity.chatStarting', 'Starting sign-in…')
              : finishInBrowser}
      </span>
    </div>
  )
}
