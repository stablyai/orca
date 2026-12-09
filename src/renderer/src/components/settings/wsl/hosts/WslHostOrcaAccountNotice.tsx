import { CircleAlert } from 'lucide-react'
import { toast } from 'sonner'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { ORCA_ACCOUNT_APPROVE_IN_BROWSER_RUNTIME_CAPABILITY } from '../../../../../../shared/orca-account-runtime-capabilities'
import type { OrcaAccountServerStatus } from '../../../../../../shared/orca-account-server-sign-in'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  cancelBotHostSignIn,
  startBotHostSignIn,
  useBotHostOrcaAccount,
  useBotHostSignIn,
  type BotHostSignInView
} from '@/lib/bot-host-orca-account'
import { useBotHostHas, useBotHostVerified } from '@/lib/bot-host-status'
import { Button } from '../../../ui/button'
import { LoadingSpinner } from '../../../ui/LoadingSpinner'

export type WslHostOrcaAccountNoticeViewProps = {
  hostName: string
  account: Pick<OrcaAccountServerStatus, 'state' | 'storage'>
  signIn: BotHostSignInView
  updateRequired: boolean
  variant?: 'row' | 'card'
  onSignIn: () => void
  onCancel: () => void
  onCopyLink: (url: string) => void
}

/** Warning with inline sign-in action when a managed WSL host is signed out or expired. */
export function WslHostOrcaAccountNoticeView({
  hostName,
  account,
  signIn,
  updateRequired,
  variant = 'row',
  onSignIn,
  onCancel,
  onCopyLink
}: WslHostOrcaAccountNoticeViewProps): React.JSX.Element | null {
  const t = useTranslate()
  if (account.state !== 'signed-out' && account.state !== 'reconnect-required') {
    return null
  }
  const expired = account.state === 'reconnect-required'
  const cantSave = account.storage.kind === 'refused' ? account.storage.reason : null
  const canStart = cantSave === null && !updateRequired
  const isWaiting = signIn.phase === 'waiting'
  const isStarting = signIn.phase === 'starting'

  const heading = expired
    ? t('components.settings.wslHosts.account.expiredTitle', '{{host}}’s Orca sign-in expired', {
        host: hostName
      })
    : t('components.settings.wslHosts.account.signedOutTitle', '{{host}} is signed out', {
        host: hostName
      })

  const detail =
    cantSave !== null
      ? t('bots.host.notice.cantSave', '{{host}} can’t save an Orca sign-in: {{reason}}', {
          host: hostName,
          reason: cantSave
        })
      : updateRequired
        ? t(
            'components.settings.wslHosts.account.updateFirst',
            'Update Orca on {{host}} to sign it in for direct mobile Relay access.',
            { host: hostName }
          )
        : expired
          ? t(
              'components.settings.wslHosts.account.expiredBody',
              'Sign in again so phones can keep {{host}} directly reachable over Orca Relay.',
              { host: hostName }
            )
          : t(
              'components.settings.wslHosts.account.signedOutBody',
              'Direct phone pairing over Orca Relay (“Keep reachable”) needs {{host}} signed in.',
              { host: hostName }
            )

  const buttonLabel = expired
    ? t('components.settings.wslHosts.account.signInAgain', 'Sign in again')
    : t('components.settings.wslHosts.account.signIn', 'Sign in')

  return (
    <div
      data-testid="wsl-host-signed-out-notice"
      className={cn(
        'flex items-start gap-2.5 border border-border text-xs',
        variant === 'card' ? 'rounded-lg bg-muted/40 p-3' : 'rounded-md bg-muted/30 px-3 py-2'
      )}
    >
      <CircleAlert
        className={cn(
          'mt-0.5 shrink-0 text-status-warning',
          variant === 'card' ? 'size-4' : 'size-3.5'
        )}
        aria-hidden
      />
      <div className="min-w-0 flex-1 space-y-1.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className={cn('font-medium text-foreground', variant === 'card' && 'text-sm')}>
              {heading}
            </p>
            <p className="text-muted-foreground">{detail}</p>
          </div>
          {canStart && !isWaiting ? (
            <Button
              type="button"
              size={variant === 'card' ? 'sm' : 'xs'}
              variant="outline"
              disabled={isStarting}
              onClick={onSignIn}
            >
              {isStarting ? <LoadingSpinner className="size-3" /> : null}
              {buttonLabel}
            </Button>
          ) : null}
        </div>
        {signIn.phase === 'failed' && signIn.error ? (
          <p className="text-destructive">{signIn.error}</p>
        ) : null}
        {isWaiting ? (
          <div className="space-y-1">
            <p role="status" className="flex items-start gap-1.5 text-muted-foreground">
              <LoadingSpinner className="mt-0.5 size-3 shrink-0" />
              <span>
                {t(
                  'bots.host.signIn.waitingSystemBrowser',
                  'Approve in your browser. Check the page shows {{code}}.',
                  { code: signIn.prompt.userCode }
                )}
              </span>
            </p>
            <div className="flex items-center gap-1">
              <Button
                type="button"
                size="xs"
                variant="ghost"
                onClick={() => onCopyLink(signIn.prompt.verificationUrl)}
              >
                {t('bots.host.signIn.copyLink', 'Copy link')}
              </Button>
              <Button type="button" size="xs" variant="ghost" onClick={onCancel}>
                {t('bots.host.signIn.cancel', 'Cancel')}
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}

/** E9-safe signed-out warning for a managed WSL host: never queries unless the host is `ready`. */
export function WslHostOrcaAccountNotice({
  environmentId,
  hostName,
  ready,
  variant = 'row'
}: {
  environmentId: string
  hostName: string
  ready: boolean
  variant?: 'row' | 'card'
}): React.JSX.Element | null {
  const t = useTranslate()
  const hostId = toRuntimeExecutionHostId(environmentId)
  // E9: stopped/idle/connecting WSL distros must never be probed for account status.
  const account = useBotHostOrcaAccount(hostId, ready)
  const signIn = useBotHostSignIn(hostId)
  const verified = useBotHostVerified(hostId)
  const approves = useBotHostHas(hostId, ORCA_ACCOUNT_APPROVE_IN_BROWSER_RUNTIME_CAPABILITY)
  if (!ready || !account) {
    return null
  }
  return (
    <WslHostOrcaAccountNoticeView
      hostName={hostName}
      account={account}
      signIn={signIn}
      updateRequired={verified && !approves}
      variant={variant}
      onSignIn={() => void startBotHostSignIn(hostId)}
      onCancel={() => cancelBotHostSignIn(hostId)}
      onCopyLink={(url) =>
        void window.api.ui
          .writeClipboardText(url)
          .then(() => toast.success(t('bots.host.signIn.copied', 'Link copied.')))
          .catch(() => undefined)
      }
    />
  )
}
