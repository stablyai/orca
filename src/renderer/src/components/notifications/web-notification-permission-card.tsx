import { useEffect, useState } from 'react'
import { BellRing, Check, TriangleAlert } from 'lucide-react'
import { Button } from '@/components/ui/button'
import {
  BROWSER_NOTIFICATION_PERMISSION_CHANGED_EVENT,
  requestBrowserNotificationPermission
} from '@/lib/notifications/browser-notification-permission'
import { useTranslate } from '@/i18n/use-translate'

export type WebNotificationPermissionState =
  | 'insecure'
  | 'unsupported'
  | 'default'
  | 'denied'
  | 'granted'

export function resolveWebNotificationPermissionState(): WebNotificationPermissionState {
  if (typeof window === 'undefined' || window.isSecureContext !== true) {
    return 'insecure'
  }
  if (typeof Notification === 'undefined') {
    return 'unsupported'
  }
  return Notification.permission
}

async function runPermissionRequest(
  setRequesting: (value: boolean) => void,
  setState: (value: WebNotificationPermissionState) => void
): Promise<void> {
  setRequesting(true)
  try {
    await requestBrowserNotificationPermission()
    setState(resolveWebNotificationPermissionState())
  } finally {
    setRequesting(false)
  }
}

export function WebNotificationPermissionCard({
  notificationsEnabled = true
}: {
  notificationsEnabled?: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const [state, setState] = useState<WebNotificationPermissionState>(
    resolveWebNotificationPermissionState
  )
  const [requesting, setRequesting] = useState(false)

  useEffect(() => {
    const refresh = (): void => {
      setState(resolveWebNotificationPermissionState())
    }
    refresh()
    window.addEventListener('focus', refresh)
    window.addEventListener(BROWSER_NOTIFICATION_PERMISSION_CHANGED_EVENT, refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.removeEventListener('focus', refresh)
      window.removeEventListener(BROWSER_NOTIFICATION_PERMISSION_CHANGED_EVENT, refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])

  const requestPermission = (): void => {
    void runPermissionRequest(setRequesting, setState)
  }

  if (state === 'insecure') {
    return (
      <section className="rounded-lg border border-border px-4 py-3.5">
        <div className="flex min-w-0 items-start gap-3">
          <BellRing className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 space-y-0.5">
            <div className="text-sm font-medium text-foreground">
              {t(
                'settings.notifications.webPermission.insecureTitle',
                'Browser notifications need HTTPS or localhost'
              )}
            </div>
            <p className="max-w-[58ch] text-[13px] leading-relaxed text-muted-foreground">
              {t(
                'settings.notifications.webPermission.insecureDescription',
                'Open Orca over HTTPS or on localhost to allow browser notifications.'
              )}
            </p>
          </div>
        </div>
      </section>
    )
  }

  if (state === 'unsupported') {
    return (
      <section className="rounded-lg border border-border px-4 py-3.5">
        <div className="flex min-w-0 items-start gap-3">
          <BellRing className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 space-y-0.5">
            <div className="text-sm font-medium text-foreground">
              {t(
                'settings.notifications.webPermission.unsupportedTitle',
                'This browser does not support notifications'
              )}
            </div>
            <p className="max-w-[58ch] text-[13px] leading-relaxed text-muted-foreground">
              {t(
                'settings.notifications.webPermission.unsupportedDescription',
                'Use a browser with notification support over HTTPS or localhost.'
              )}
            </p>
          </div>
        </div>
      </section>
    )
  }

  if (state === 'granted') {
    if (!notificationsEnabled) {
      return null
    }
    return (
      <section className="flex items-start gap-3 rounded-lg border border-border px-4 py-3.5">
        <Check className="mt-0.5 size-4 shrink-0 text-foreground" />
        <div className="min-w-0 space-y-0.5">
          <div className="text-sm font-medium text-foreground">
            {t(
              'auto.components.onboarding.NotificationStep.fd84d3e9b8',
              'Notifications are enabled'
            )}
          </div>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {t(
              'settings.notifications.webPermission.grantedDescription',
              'Your browser will alert you when agents finish or terminals need attention.'
            )}
          </p>
        </div>
      </section>
    )
  }

  if (state === 'denied') {
    return (
      <section role="alert" className="rounded-lg border border-status-warning-border px-4 py-3.5">
        <div className="flex min-w-0 items-start gap-3">
          <TriangleAlert className="mt-0.5 size-4 shrink-0 text-status-warning" />
          <div className="min-w-0 space-y-0.5">
            <div className="text-sm font-medium text-foreground">
              {t(
                'settings.notifications.webPermission.deniedTitle',
                'Your browser is blocking Orca notifications'
              )}
            </div>
            <p className="max-w-[58ch] text-[13px] leading-relaxed text-muted-foreground">
              {t(
                'settings.notifications.webPermission.deniedDescription',
                'Allow notifications for this site in your browser’s site settings, then reload Orca.'
              )}
            </p>
          </div>
        </div>
      </section>
    )
  }

  return (
    <section className="rounded-lg border border-border px-4 py-3.5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 items-start gap-3">
          <BellRing className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
          <div className="min-w-0 space-y-0.5">
            <div className="text-sm font-medium text-foreground">
              {t(
                'settings.notifications.webPermission.defaultTitle',
                'Allow browser notifications for Orca'
              )}
            </div>
            <p className="max-w-[58ch] text-[13px] leading-relaxed text-muted-foreground">
              {t(
                'settings.notifications.webPermission.defaultDescription',
                'Grant this site permission to show Orca notifications while the tab is in the background.'
              )}
            </p>
          </div>
        </div>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="gap-2"
          disabled={requesting}
          onClick={requestPermission}
        >
          <BellRing className="size-3.5" />
          {t('settings.notifications.webPermission.allow', 'Allow notifications')}
        </Button>
      </div>
    </section>
  )
}
