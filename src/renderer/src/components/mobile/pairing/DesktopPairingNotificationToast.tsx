import { useState } from 'react'
import { Check, Loader2, Monitor, Smartphone, Terminal, X } from 'lucide-react'
import { toast } from 'sonner'
import { Trans } from 'react-i18next'
import type { DesktopPairingNotification } from '../../../../../shared/remote-runtime/pairing/desktop-pairing-notification'
import type { AppState } from '@/store/types'
import { cn } from '@/lib/class-names'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { MOBILE_SETTING_ANCHORS } from '../../settings/mobile/mobile-pane-search'

const NORMAL_PAIRING_TOAST_DURATION_MS = 10_000
const REVOKED_TOAST_DURATION_MS = 4_500

export type DesktopPairingNotificationDeps = {
  openSettingsPage: AppState['openSettingsPage']
  openSettingsTarget: AppState['openSettingsTarget']
  revokeDevice: (args: { deviceId: string }) => Promise<{ revoked: boolean }>
  revokeRuntimeAccess: (args: { deviceId: string }) => Promise<{ revoked: boolean }>
}

function isAttentionNotice(notification: DesktopPairingNotification): boolean {
  return (
    notification.kind === 'cli-offer-created' ||
    notification.source === 'loopback' ||
    notification.source === 'public'
  )
}

function NoticeDismissButton({
  label,
  disabled,
  onClick
}: {
  label: string
  disabled?: boolean
  onClick: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      data-close-button
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="absolute -top-2.5 -start-2.5 grid size-6 cursor-pointer place-items-center rounded-full border border-[var(--notice-border)] bg-[var(--notice-surface)] text-[var(--notice-description)] transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
    >
      <X className="size-3" aria-hidden="true" />
    </button>
  )
}

export function DesktopPairingNotificationCard({
  notification,
  initialStatus = 'active',
  onManage,
  onRevoke,
  onDismiss
}: {
  notification: DesktopPairingNotification
  initialStatus?: 'active' | 'revoking' | 'revoked' | 'error'
  onManage: () => void
  onRevoke: () => Promise<boolean>
  onDismiss: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [status, setStatus] = useState<'active' | 'revoking' | 'revoked' | 'error'>(initialStatus)
  const attention = isAttentionNotice(notification)
  const isRevoking = status === 'revoking'

  const handleRevoke = (): void => {
    if (isRevoking || status === 'revoked') {
      return
    }
    setStatus('revoking')
    void onRevoke()
      .then((revoked) => {
        setStatus(revoked ? 'revoked' : 'error')
      })
      .catch(() => {
        setStatus('error')
      })
  }

  const deviceName =
    notification.kind === 'device-paired'
      ? notification.deviceName.trim() ||
        t('auto.components.mobile.DesktopPairingNotificationToast.defaultDeviceName', 'A device')
      : ''

  if (status === 'revoked') {
    return (
      <div
        data-toast-card
        className="relative flex w-full items-start gap-3 rounded-xl border border-[var(--notice-border)] bg-[var(--notice-surface)] p-4 text-popover-foreground shadow-notice"
      >
        <NoticeDismissButton
          label={t('auto.components.mobile.DesktopPairingNotificationToast.dismiss', 'Dismiss')}
          onClick={onDismiss}
        />
        <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-status-success-border bg-status-success-background text-status-success">
          <Check className="size-4" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold leading-[1.3] tracking-[-0.005em] text-popover-foreground">
            {t(
              'auto.components.mobile.DesktopPairingNotificationToast.revokedTitle',
              'Access revoked'
            )}
          </p>
          <p className="mt-0.5 text-[13px] leading-[1.45] text-[var(--notice-description)] [overflow-wrap:anywhere]">
            {notification.kind === 'cli-offer-created'
              ? t(
                  'auto.components.mobile.DesktopPairingNotificationToast.revokedOfferBody',
                  'This pairing link can no longer be used.'
                )
              : t(
                  'auto.components.mobile.DesktopPairingNotificationToast.revokedDeviceBody',
                  '{{deviceName}} has been disconnected and can no longer connect.',
                  { deviceName }
                )}
          </p>
        </div>
      </div>
    )
  }

  const Icon =
    notification.kind === 'cli-offer-created'
      ? Terminal
      : notification.scope === 'mobile'
        ? Smartphone
        : Monitor

  const title =
    notification.kind === 'cli-offer-created'
      ? notification.scope === 'mobile'
        ? t(
            'auto.components.mobile.DesktopPairingNotificationToast.cliMobileTitle',
            'Mobile pairing link created'
          )
        : t(
            'auto.components.mobile.DesktopPairingNotificationToast.cliRuntimeTitle',
            'Remote access link created'
          )
      : notification.scope === 'mobile'
        ? t(
            'auto.components.mobile.DesktopPairingNotificationToast.pairedMobileTitle',
            'Phone paired'
          )
        : t(
            'auto.components.mobile.DesktopPairingNotificationToast.pairedRuntimeTitle',
            'Remote client paired'
          )

  const badgeLabel =
    notification.kind === 'cli-offer-created'
      ? t('auto.components.mobile.DesktopPairingNotificationToast.cliBadge', 'CLI')
      : notification.source === 'loopback'
        ? t('auto.components.mobile.DesktopPairingNotificationToast.localBadge', 'This computer')
        : notification.source === 'public'
          ? t(
              'auto.components.mobile.DesktopPairingNotificationToast.publicBadge',
              'External network'
            )
          : notification.source === 'relay'
            ? t('auto.components.mobile.DesktopPairingNotificationToast.relayBadge', 'Relay')
            : notification.source === 'tailnet'
              ? t('auto.components.mobile.DesktopPairingNotificationToast.tailnetBadge', 'Tailnet')
              : null

  const description =
    notification.kind === 'cli-offer-created' ? (
      <Trans
        i18n={i18n}
        defaults={t(
          'auto.components.mobile.DesktopPairingNotificationToast.cliBody',
          'Created from the command line on this computer. Revoke it if you did not run <code>orca pair</code>.'
        )}
        components={{
          code: (
            <code className="rounded bg-[var(--notice-secondary)] px-1 py-0.5 font-mono text-[12px] text-popover-foreground" />
          )
        }}
      />
    ) : notification.source === 'loopback' ? (
      t(
        'auto.components.mobile.DesktopPairingNotificationToast.pairedLoopbackBody',
        '{{deviceName}} connected from this computer. Revoke access if you did not expect this.',
        { deviceName }
      )
    ) : notification.source === 'public' ? (
      t(
        'auto.components.mobile.DesktopPairingNotificationToast.pairedPublicBody',
        '{{deviceName}} connected from an external network. Revoke access if you did not expect this.',
        { deviceName }
      )
    ) : notification.source === 'relay' ? (
      t(
        'auto.components.mobile.DesktopPairingNotificationToast.pairedRelayBody',
        '{{deviceName}} connected via Orca Relay.',
        { deviceName }
      )
    ) : notification.source === 'tailnet' ? (
      t(
        'auto.components.mobile.DesktopPairingNotificationToast.pairedTailnetBody',
        '{{deviceName}} connected over Tailnet.',
        { deviceName }
      )
    ) : (
      t(
        'auto.components.mobile.DesktopPairingNotificationToast.pairedLocalNetworkBody',
        '{{deviceName}} connected on your local network.',
        { deviceName }
      )
    )

  return (
    <div
      data-toast-card
      className="relative flex w-full flex-col gap-3 rounded-xl border border-[var(--notice-border)] bg-[var(--notice-surface)] p-4 text-popover-foreground shadow-notice"
    >
      <NoticeDismissButton
        label={t('auto.components.mobile.DesktopPairingNotificationToast.dismiss', 'Dismiss')}
        disabled={isRevoking}
        onClick={onDismiss}
      />
      <div className="flex items-start gap-3">
        <div
          className={cn(
            'mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border',
            attention
              ? 'border-status-warning-border bg-status-warning-background text-status-warning-foreground'
              : 'border-[var(--notice-border)] bg-[var(--notice-secondary)] text-popover-foreground'
          )}
        >
          <Icon className="size-4" aria-hidden="true" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <p className="text-sm font-semibold leading-[1.3] tracking-[-0.005em] text-popover-foreground [overflow-wrap:anywhere]">
              {title}
            </p>
            {badgeLabel ? (
              <span
                className={cn(
                  'inline-flex items-center rounded-full border px-1.5 py-0.5 text-3xs font-medium leading-none',
                  attention
                    ? 'border-status-warning-border bg-status-warning-background text-status-warning-foreground'
                    : 'border-[var(--notice-border)] bg-[var(--notice-secondary)] text-[var(--notice-description)]'
                )}
              >
                {badgeLabel}
              </span>
            ) : null}
          </div>
          <p className="mt-1 text-[13px] leading-[1.45] text-[var(--notice-description)] [overflow-wrap:anywhere]">
            {description}
          </p>
          {status === 'error' ? (
            <p className="mt-1.5 text-xs text-destructive">
              {t(
                'auto.components.mobile.DesktopPairingNotificationToast.revokeError',
                'Could not revoke access. Open Settings to review connected devices.'
              )}
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {attention ? (
          <>
            <Button
              type="button"
              variant="ghost-muted"
              size="sm-notice"
              disabled={isRevoking}
              onClick={onManage}
            >
              {t('auto.components.mobile.DesktopPairingNotificationToast.manage', 'Manage')}
            </Button>
            <Button
              type="button"
              variant="destructive-chip"
              size="sm-notice"
              disabled={isRevoking}
              onClick={handleRevoke}
            >
              {isRevoking ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  {t(
                    'auto.components.mobile.DesktopPairingNotificationToast.revoking',
                    'Revoking…'
                  )}
                </>
              ) : (
                t('auto.components.mobile.DesktopPairingNotificationToast.revoke', 'Revoke')
              )}
            </Button>
          </>
        ) : (
          <>
            <Button
              type="button"
              variant="ghost-muted-destructive"
              size="sm-notice"
              disabled={isRevoking}
              onClick={handleRevoke}
            >
              {isRevoking ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                  {t(
                    'auto.components.mobile.DesktopPairingNotificationToast.revoking',
                    'Revoking…'
                  )}
                </>
              ) : (
                t('auto.components.mobile.DesktopPairingNotificationToast.revoke', 'Revoke')
              )}
            </Button>
            <Button
              type="button"
              variant="secondary"
              size="sm-notice"
              disabled={isRevoking}
              onClick={onManage}
            >
              {t('auto.components.mobile.DesktopPairingNotificationToast.manage', 'Manage')}
            </Button>
          </>
        )}
      </div>
    </div>
  )
}

export function showDesktopPairingNotificationToast(
  notification: DesktopPairingNotification,
  deps: DesktopPairingNotificationDeps
): void {
  // Share one toast ID per device so a first connection replaces a prior CLI-offer toast in place.
  const id = `desktop-pairing:${notification.deviceId}`
  const attention = isAttentionNotice(notification)

  const dismiss = (): void => {
    toast.dismiss(id)
  }

  const openSettings = (): void => {
    if (notification.scope === 'mobile') {
      deps.openSettingsTarget({
        pane: 'mobile',
        repoId: null,
        sectionId: MOBILE_SETTING_ANCHORS.devices
      })
    } else {
      deps.openSettingsTarget({
        pane: 'servers',
        repoId: null,
        sectionId: 'share-computer'
      })
    }
    deps.openSettingsPage()
    toast.dismiss(id)
  }

  const revoke = async (): Promise<boolean> => {
    const result =
      notification.scope === 'mobile'
        ? await deps.revokeDevice({ deviceId: notification.deviceId })
        : await deps.revokeRuntimeAccess({ deviceId: notification.deviceId })
    if (result.revoked) {
      toast.custom(
        () => (
          <DesktopPairingNotificationCard
            key={`${notification.kind}:revoked`}
            notification={notification}
            initialStatus="revoked"
            onManage={openSettings}
            onRevoke={() => Promise.resolve(true)}
            onDismiss={dismiss}
          />
        ),
        {
          id,
          className: 'w-[var(--width)]',
          duration: REVOKED_TOAST_DURATION_MS,
          closeButton: false,
          dismissible: true
        }
      )
    }
    return result.revoked
  }

  toast.custom(
    () => (
      <DesktopPairingNotificationCard
        key={`${notification.kind}:active`}
        notification={notification}
        onManage={openSettings}
        onRevoke={revoke}
        onDismiss={dismiss}
      />
    ),
    {
      id,
      className: 'w-[var(--width)]',
      duration: attention ? Infinity : NORMAL_PAIRING_TOAST_DURATION_MS,
      closeButton: false,
      dismissible: true
    }
  )
}
