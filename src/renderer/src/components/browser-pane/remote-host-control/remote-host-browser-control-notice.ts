import { createElement } from 'react'
import { toast } from 'sonner'
import type { DesktopBrowserBridgeHostNotice } from '../../../../../shared/browser/client-hosting/desktop-browser-bridge-host-control-contract'
import { translate } from '@/i18n/i18n'
import { RemoteHostBrowserControlToastCard } from './remote-host-browser-control-toast-card'

export type RemoteHostBrowserControlActions = {
  stop: (targetId: string) => Promise<void>
  disallow: (targetId: string) => Promise<boolean>
}

export function remoteHostBrowserControlNoticeId(targetId: string): string {
  return `remote-host-browser-control:${targetId}`
}

/** Non-blocking: the host keeps working unless the person answers Stop, Don't allow or Got it. */
export function showRemoteHostBrowserControlNotice(
  notice: DesktopBrowserBridgeHostNotice,
  actions: RemoteHostBrowserControlActions
): void {
  const host = notice.hostLabel
  const toastId = remoteHostBrowserControlNoticeId(notice.targetId)
  const dismiss = (): void => {
    toast.dismiss(toastId)
  }
  const stopped = (): void => {
    toast.success(
      translate(
        'remoteHostBrowserControl.stopped',
        '{{host}} stopped controlling browser tabs until Orca restarts.',
        { host }
      )
    )
  }
  const disallowed = (): void => {
    toast.success(
      translate(
        'remoteHostBrowserControl.disallowed',
        '{{host}} can no longer control browser tabs. Turn it back on in Settings > SSH.',
        { host }
      )
    )
  }
  const failed = (): void => {
    toast.error(
      translate(
        'remoteHostBrowserControl.failed',
        'Couldn’t stop {{host}}. Turn off its browser control in Settings > SSH.',
        { host }
      )
    )
  }
  const stop = (): void => {
    dismiss()
    void actions.stop(notice.targetId).then(stopped, failed)
  }
  const disallow = (): void => {
    dismiss()
    void actions
      .disallow(notice.targetId)
      .then((turnedOff) => (turnedOff ? disallowed() : stopped()), failed)
  }
  toast.custom(
    () =>
      createElement(RemoteHostBrowserControlToastCard, {
        host,
        canDisallow: notice.canDisallow,
        onStop: stop,
        onDisallow: disallow,
        onDismiss: dismiss
      }),
    {
      id: toastId,
      duration: Number.POSITIVE_INFINITY,
      closeButton: false,
      dismissible: true,
      unstyled: true
    }
  )
}
