import { toast } from 'sonner'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'
import { translate } from '@/i18n/i18n'

type Provider = 'claude' | 'codex'
const latestAttempt = { claude: 0, codex: 0 }
const toastId = (provider: Provider, attempt: number) =>
  `account-sign-in-retry:${provider}:${attempt}`

export function beginSignInAttempt(provider: Provider): number {
  if (latestAttempt[provider] > 0) {
    toast.dismiss(toastId(provider, latestAttempt[provider]))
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
  toast.error(title, {
    id: toastId(provider, attempt),
    duration: 10_000,
    classNames: INLINE_ACTION_CLASS_NAMES,
    ...(isLatestSignInAttempt(provider, attempt) && {
      action: {
        label: translate('auto.store.slices.runtime.status.tryAgain', 'Try again'),
        onClick: () => void (isLatestSignInAttempt(provider, attempt) && onRetry())
      }
    })
  })
}
