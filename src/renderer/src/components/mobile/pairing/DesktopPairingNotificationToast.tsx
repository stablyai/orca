import { useState } from 'react'
import { Check, Loader2 } from 'lucide-react'
import { showToastCard } from '@/lib/notifications/toast-history'
import { translate } from '@/i18n/i18n'
import { toastDurationMs } from '@/lib/notifications/toast-duration'
import { useAppStore } from '@/store/index'
import { toast } from 'sonner'
import { Trans } from 'react-i18next'
import type { DesktopPairingNotification } from '#shared/remote-runtime/pairing/desktop-pairing-notification'
import { isPlaceholderRuntimeLinkName } from '#shared/remote-runtime/host-catalog/runtime-access-grants'
import { isPlaceholderMobileDeviceLabel } from '#shared/remote-runtime/pairing/mobile-device-label'
import type { AppState } from '@/store/types'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../ui/button'
import { NoticeCloseButton } from '../../ui/notice-close-button'
import { MOBILE_SETTING_ANCHORS } from '../../settings/mobile/mobile-pane-search'

const REVOKED_TOAST_DURATION_MS = 4_500

export type DesktopPairingNotificationDeps = {
  openSettingsPage: AppState['openSettingsPage']
  openSettingsTarget: AppState['openSettingsTarget']
  revokeDevice: (args: {
    deviceId: string
  }) => Promise<{ revoked: boolean; alreadyRevoked?: boolean }>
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
  // Unused, this link is on no list behind Manage, so only its notice can cancel it.
  const canRevoke = notification.kind === 'cli-offer-created' && notification.scope === 'mobile'
  const viaAccount = notification.kind === 'device-paired' && notification.viaAccount === true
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

  // A code is created under "Mobile <date>"; the phone sends its own name a moment later.
  const deviceName =
    notification.kind === 'device-paired'
      ? isPlaceholderMobileDeviceLabel(notification.deviceName) ||
        isPlaceholderRuntimeLinkName(notification.deviceName)
        ? t('auto.components.mobile.DesktopPairingNotificationToast.defaultDeviceName', 'A device')
        : notification.deviceName.trim()
      : ''

  if (status === 'revoked') {
    return (
      <div
        data-toast-card
        className="relative flex w-full items-start gap-3 rounded-xl border border-[var(--notice-border)] bg-[var(--notice-surface)] p-4 text-popover-foreground shadow-notice"
      >
        <NoticeCloseButton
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
            {t(
              'auto.components.mobile.DesktopPairingNotificationToast.revokedOfferBody',
              'This pairing link can no longer be used.'
            )}
          </p>
        </div>
      </div>
    )
  }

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
            'Phone connected'
          )
        : t(
            'auto.components.mobile.DesktopPairingNotificationToast.pairedRuntimeTitle',
            'Remote client paired'
          )

  const description =
    notification.kind === 'cli-offer-created' ? (
      <Trans
        i18n={i18n}
        defaults={
          canRevoke
            ? t(
                'auto.components.mobile.DesktopPairingNotificationToast.cliBody',
                'Created from the command line on this computer. Revoke it if you did not run <code>orca pair</code>.'
              )
            : t(
                'auto.components.mobile.DesktopPairingNotificationToast.cliManageBody',
                'Created from the command line on this computer. If you did not run <code>orca pair</code>, choose Manage.'
              )
        }
        components={{
          code: (
            <code className="rounded bg-[var(--notice-secondary)] px-1 py-0.5 font-mono text-[12px] text-popover-foreground" />
          )
        }}
      />
    ) : viaAccount ? (
      t(
        'auto.components.mobile.DesktopPairingNotificationToast.accountPhoneBody',
        '{{deviceName}} connected using your Orca account.',
        { deviceName }
      )
    ) : notification.source === 'loopback' ? (
      t(
        'auto.components.mobile.DesktopPairingNotificationToast.loopbackManageBody',
        '{{deviceName}} connected from this computer. If you did not expect this, choose Manage.',
        { deviceName }
      )
    ) : notification.source === 'public' ? (
      t(
        'auto.components.mobile.DesktopPairingNotificationToast.publicManageBody',
        '{{deviceName}} connected from an external network. If you did not expect this, choose Manage.',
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
      <NoticeCloseButton
        label={t('auto.components.mobile.DesktopPairingNotificationToast.dismiss', 'Dismiss')}
        disabled={isRevoking}
        onClick={onDismiss}
      />
      <div className="min-w-0">
        <p className="text-sm font-semibold leading-[1.3] tracking-[-0.005em] text-popover-foreground [overflow-wrap:anywhere]">
          {title}
        </p>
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
      <div className="flex flex-wrap items-center justify-end gap-2">
        {canRevoke ? (
          <Button
            type="button"
            variant="ghost-destructive"
            size="sm-notice"
            className="-ml-3 mr-auto"
            disabled={isRevoking}
            onClick={handleRevoke}
          >
            {isRevoking ? (
              <>
                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                {t('auto.components.mobile.DesktopPairingNotificationToast.revoking', 'Revoking…')}
              </>
            ) : (
              t('auto.components.mobile.DesktopPairingNotificationToast.revoke', 'Revoke')
            )}
          </Button>
        ) : null}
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
          variant="default"
          size="sm-notice"
          disabled={isRevoking}
          onClick={onDismiss}
        >
          {t('auto.components.mobile.DesktopPairingNotificationToast.okay', 'Okay')}
        </Button>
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
    const result = await deps.revokeDevice({ deviceId: notification.deviceId })
    const revokedOrAlreadyGone = result.revoked || result.alreadyRevoked === true
    if (revokedOrAlreadyGone) {
      showToastCard(
        {
          title: translate(
            'auto.components.mobile.DesktopPairingNotificationToast.revokedTitle',
            'Access revoked'
          ),
          description: translate(
            'auto.components.mobile.DesktopPairingNotificationToast.revokedOfferBody',
            'This pairing link can no longer be used.'
          )
        },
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
          duration:
            toastDurationMs(useAppStore.getState().settings?.notifications?.toastDuration) ??
            REVOKED_TOAST_DURATION_MS,
          closeButton: false,
          dismissible: true
        }
      )
    }
    return revokedOrAlreadyGone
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
      duration: Infinity,
      closeButton: false,
      dismissible: true
    }
  )
}
