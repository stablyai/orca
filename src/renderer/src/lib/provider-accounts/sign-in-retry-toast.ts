import { toast } from 'sonner'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'
import { translate } from '@/i18n/i18n'

type Provider = 'claude' | 'codex'
const latestAttempt = { claude: 0, codex: 0 }
const shownToastId: Record<Provider, string | null> = { claude: null, codex: null }
const toastId = (provider: Provider, attempt: number) =>
  `account-sign-in-retry:${provider}:${attempt}`

export function beginSignInAttempt(provider: Provider): number {
  const id = shownToastId[provider]
  if (id) {
    shownToastId[provider] = null
    toast.dismiss(id)
  }
  return ++latestAttempt[provider]
}

export const isLatestSignInAttempt = (provider: Provider, attempt: number): boolean =>
  attempt > 0 && latestAttempt[provider] === attempt

export function showSignInClosedEarlyToast(
  provider: Provider,
  attempt: number,
  title: string,
  onRetry: () => void
): void {
  const id = toastId(provider, attempt)
  const latest = isLatestSignInAttempt(provider, attempt)
  const clearShown = () => {
    if (shownToastId[provider] === id) {
      shownToastId[provider] = null
    }
  }
  if (latest) {
    shownToastId[provider] = id
  }
  toast.error(title, {
    id,
    duration: 10_000,
    classNames: INLINE_ACTION_CLASS_NAMES,
    ...(latest && {
      onDismiss: clearShown,
      onAutoClose: clearShown,
      action: {
        label: translate('auto.store.slices.runtime.status.tryAgain', 'Try again'),
        onClick: () => {
          clearShown()
          if (isLatestSignInAttempt(provider, attempt)) {
            onRetry()
          }
        }
      }
    })
  })
}
