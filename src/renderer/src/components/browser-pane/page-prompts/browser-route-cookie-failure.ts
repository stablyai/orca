import { toast } from 'sonner'
import type { BrowserRouteCookieFailure } from '../../../../../shared/browser/cookies/browser-route-cookie-recovery'
import type { ConfirmationDialogContextValue } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { translate as t } from '@/i18n/i18n'
import { translateBrowserSessionProfileLabel } from '@/lib/browser/profiles/browser-session-profile-label'
import { notifyCookieRefreshSourcesChanged } from '@/lib/browser/cookies/browser-cookie-refresh-events'
import {
  classifyAttachFailureCause,
  describeAttachFailure
} from '../host-guest/lifecycle/browser-session-attach-failure-copy'
import { attachFailureTitle } from '../navigate/browser-notices'

export function showRouteCookieFailure(
  failure: BrowserRouteCookieFailure,
  confirm: ConfirmationDialogContextValue
): void {
  const id = `browser-cookie-restore-${failure.jarId}`
  if (failure.recovered) {
    toast.dismiss(id)
    return
  }
  const cause = classifyAttachFailureCause(failure.code)
  const values = {
    profile: translateBrowserSessionProfileLabel(failure.profileLabel, failure.profileId),
    host: failure.hostLabel
  }
  const { recoveryId } = failure
  const clear = async (): Promise<void> => {
    if (
      !recoveryId ||
      !(await confirm({
        title: t(
          'browser.profileCookieClear.confirmTitle',
          'Clear cookies in {{profile}} on {{host}}?',
          values
        ),
        description: t(
          'browser.guestRecovery.confirmRouteClear',
          'This signs you out of every site in this profile on this route on this computer. Streamed pages and other routes keep their cookies.'
        ),
        confirmLabel: t('browser.profileCookieClear.clear', 'Clear'),
        cancelLabel: t('browser.profileCookieClear.cancel', 'Cancel'),
        confirmVariant: 'destructive'
      }))
    ) {
      return
    }
    const cleared = await window.api.browser
      .sessionRecoverRouteCookies?.({ recoveryId })
      .catch(() => false)
    notifyCookieRefreshSourcesChanged()
    if (cleared) {
      toast.dismiss(id)
      toast.success(
        t('browser.guestRecovery.routeCleared', 'Cookies cleared. Try opening the page again.')
      )
    } else {
      toast.error(
        t(
          'browser.profileCookieClear.failed',
          "Couldn't clear cookies in {{profile}} on {{host}}. Try again.",
          values
        )
      )
    }
  }
  toast.error(attachFailureTitle(cause), {
    id,
    description: t('browser.guestRecovery.routeFailure', '{{profile}} on {{host}} — {{reason}}', {
      ...values,
      reason: describeAttachFailure(cause, 'reopen')
    }),
    ...(recoveryId
      ? {
          duration: Infinity,
          action: {
            label: t('browser.profileCookieClear.action', 'Clear cookies…'),
            onClick: () => void clear()
          }
        }
      : { action: undefined, duration: 4_000 })
  })
}
