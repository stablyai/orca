import { Trans } from 'react-i18next'
import { toast } from 'sonner'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { ORCA_ACCOUNT_APPROVE_IN_BROWSER_RUNTIME_CAPABILITY } from '../../../../../../shared/orca-account-runtime-capabilities'
import type { OrcaAccountServerStatus } from '../../../../../../shared/orca-account-server-sign-in'
import { i18n } from '@/i18n/i18n'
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

const CODE_PILL = {
  userCode: (
    <code className="rounded border border-border bg-muted px-1 py-px font-mono text-2xs font-semibold text-foreground" />
  )
}

export type WslHostAccountNoticeStatus = Pick<OrcaAccountServerStatus, 'state' | 'storage'>
export type WslHostNoticeVariant = 'row' | 'mobile-single' | 'mobile-group'

export function isWslHostAccountSignedOut(
  account: WslHostAccountNoticeStatus | null | undefined
): account is WslHostAccountNoticeStatus {
  return account?.state === 'signed-out' || account?.state === 'reconnect-required'
}

export type WslHostOrcaAccountNoticeViewProps = {
  account: WslHostAccountNoticeStatus
  signIn: BotHostSignInView
  updateRequired: boolean
  variant?: WslHostNoticeVariant
  hostName?: string
  onSignIn: () => void
  onCancel: () => void
  onCopyLink: (url: string) => void
}

/** Quiet signed-out / waiting notice for `WslHostRow` (`row`) and `Settings → Mobile` (`mobile-*`). */
export function WslHostOrcaAccountNoticeView(
  p: WslHostOrcaAccountNoticeViewProps
): React.JSX.Element | null {
  const t = useTranslate()
  if (!isWslHostAccountSignedOut(p.account)) {
    return null
  }
  const variant = p.variant ?? 'row'
  const isRow = variant === 'row'
  if (p.signIn.phase === 'waiting') {
    const { userCode, verificationUrl } = p.signIn.prompt
    return (
      <div
        data-testid={isRow ? 'wsl-host-signed-out-notice' : undefined}
        className={cn(
          'flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5 text-xs',
          isRow ? 'border-t border-border/60 pt-2.5' : 'px-3 py-2'
        )}
      >
        <p role="status" className="flex min-w-0 flex-1 items-center gap-2 text-muted-foreground">
          <LoadingSpinner className="size-3 shrink-0" />
          <span className="min-w-0">
            {!isRow && p.hostName ? (
              <>
                <span className="font-medium text-foreground">{p.hostName}</span>
                <span aria-hidden className="mx-1.5">
                  ·
                </span>
              </>
            ) : null}
            <Trans
              i18n={i18n}
              i18nKey="components.settings.wslHosts.account.confirmCode"
              defaults="Confirm <userCode>{{code}}</userCode> in your browser."
              values={{ code: userCode }}
              components={CODE_PILL}
            />
          </span>
        </p>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={() => p.onCopyLink(verificationUrl)}
          >
            {t('bots.host.signIn.copyLink', 'Copy link')}
          </Button>
          <Button type="button" size="xs" variant="ghost" onClick={p.onCancel}>
            {t('bots.host.signIn.cancel', 'Cancel')}
          </Button>
        </div>
      </div>
    )
  }

  const expired = p.account.state === 'reconnect-required'
  const cantSave = p.account.storage.kind === 'refused' ? p.account.storage.reason : null
  const cantSaveCopy =
    cantSave !== null
      ? t('components.settings.wslHosts.account.cantSave', 'Can’t save sign-in: {{reason}}', {
          reason: cantSave
        })
      : null
  const rowDetail =
    cantSaveCopy ??
    (p.updateRequired
      ? t(
          'components.settings.wslHosts.account.updateFirst',
          'Update Quibo to sign in for direct phone access.'
        )
      : t(
          'components.settings.wslHosts.account.signedOutDetail',
          'Needed for direct phone access.'
        ))
  const mobileSingleSuffix =
    cantSave !== null
      ? t(
          'components.settings.wslHosts.account.mobileSingleCantSave',
          'can’t save sign-in: {{reason}}',
          { reason: cantSave }
        )
      : p.updateRequired
        ? t(
            'components.settings.wslHosts.account.mobileSingleUpdateFirst',
            'needs a Quibo update for direct phone access.'
          )
        : expired
          ? t(
              'components.settings.wslHosts.account.mobileSingleExpired',
              'sign-in expired — needed for direct phone access.'
            )
          : t(
              'components.settings.wslHosts.account.mobileSingleSignedOut',
              'isn’t signed in — needed for direct phone access.'
            )
  const mobileGroupStatus =
    cantSaveCopy ??
    (p.updateRequired
      ? t('components.settings.wslHosts.account.mobileUpdateFirstShort', 'Update Quibo first')
      : expired
        ? t('components.settings.wslHosts.account.mobileExpiredShort', 'Sign-in expired')
        : t('components.settings.wslHosts.account.mobileSignedOutShort', 'Signed out'))

  return (
    <div
      data-testid={isRow ? 'wsl-host-signed-out-notice' : undefined}
      className={cn(
        'flex flex-wrap justify-between gap-y-2 text-xs',
        isRow
          ? 'items-start gap-x-4 border-t border-border/60 pt-2.5'
          : 'items-center gap-x-3 px-3 py-2'
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-2">
        <span
          aria-hidden
          className={cn('mt-1 size-2 shrink-0 rounded-full bg-status-warning', !isRow && 'mx-0.5')}
        />
        <div className="min-w-0 flex-1 space-y-0.5">
          {isRow ? (
            <>
              <p className="font-medium text-foreground">
                {expired
                  ? t('components.settings.wslHosts.account.expiredHeading', 'Sign-in expired')
                  : t(
                      'components.settings.wslHosts.account.signedOutHeading',
                      'Signed out of Quibo'
                    )}
              </p>
              <p className="text-muted-foreground">{rowDetail}</p>
            </>
          ) : variant === 'mobile-single' ? (
            <p className="text-muted-foreground">
              <span className="font-medium text-foreground">{p.hostName}</span> {mobileSingleSuffix}
            </p>
          ) : (
            <div className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
              <span className="font-medium text-foreground">{p.hostName}</span>
              <span className="text-muted-foreground">{mobileGroupStatus}</span>
            </div>
          )}
          {p.signIn.phase === 'failed' && p.signIn.error ? (
            <p role="alert" className="text-destructive">
              {p.signIn.error}
            </p>
          ) : null}
        </div>
      </div>
      {cantSave === null && !p.updateRequired ? (
        <Button
          type="button"
          size="xs"
          variant="outline"
          disabled={p.signIn.phase === 'starting'}
          onClick={p.onSignIn}
        >
          {p.signIn.phase === 'starting' ? <LoadingSpinner className="size-3" /> : null}
          {expired
            ? t('components.settings.wslHosts.account.signInAgain', 'Sign in again')
            : t('components.settings.wslHosts.account.signIn', 'Sign in')}
        </Button>
      ) : null}
    </div>
  )
}

/** Wires sign-in actions and host capability checks for an already-read WSL host account status. */
export function WslHostLiveOrcaAccountNotice(p: {
  hostId: ExecutionHostId
  account: WslHostAccountNoticeStatus
  variant?: WslHostNoticeVariant
  hostName?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const signIn = useBotHostSignIn(p.hostId)
  const verified = useBotHostVerified(p.hostId)
  const approves = useBotHostHas(p.hostId, ORCA_ACCOUNT_APPROVE_IN_BROWSER_RUNTIME_CAPABILITY)
  return (
    <WslHostOrcaAccountNoticeView
      account={p.account}
      signIn={signIn}
      updateRequired={verified && !approves}
      variant={p.variant}
      hostName={p.hostName}
      onSignIn={() => void startBotHostSignIn(p.hostId)}
      onCancel={() => cancelBotHostSignIn(p.hostId)}
      onCopyLink={(url) =>
        void window.api.ui
          .writeClipboardText(url)
          .then(() => toast.success(t('bots.host.signIn.copied', 'Link copied.')))
          .catch(() => undefined)
      }
    />
  )
}

/** E9-safe signed-out warning for a managed WSL host: never queries unless the host is `ready`. */
export function WslHostOrcaAccountNotice({
  environmentId,
  ready
}: {
  environmentId: string
  ready: boolean
}): React.JSX.Element | null {
  const hostId = toRuntimeExecutionHostId(environmentId)
  // E9: stopped/idle/connecting WSL distros must never be probed for account status.
  const account = useBotHostOrcaAccount(hostId, ready)
  return ready && isWslHostAccountSignedOut(account) ? (
    <WslHostLiveOrcaAccountNotice hostId={hostId} account={account} />
  ) : null
}
