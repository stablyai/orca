import { toast } from 'sonner'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'
import { translate } from '@/i18n/i18n'

export type SignInRetryProvider = 'claude' | 'codex'
type RetryRoster = {
  codexAccountsLoaded: boolean
  claudeAccountsLoaded: boolean
  rosterFailed: boolean
}

const latestAttempt: Record<SignInRetryProvider, number> = { claude: 0, codex: 0 }
const retryToastId = (provider: SignInRetryProvider): string => `account-sign-in-retry:${provider}`

export function beginSignInAttempt(provider: SignInRetryProvider): number {
  const attempt = ++latestAttempt[provider]
  toast.dismiss(retryToastId(provider))
  return attempt
}

export function showSignInClosedEarlyToast(
  provider: SignInRetryProvider,
  attempt: number,
  title: string,
  onRetry: () => void
): void {
  if (latestAttempt[provider] !== attempt) {
    return
  }
  toast.error(title, {
    id: retryToastId(provider),
    duration: 10_000,
    classNames: INLINE_ACTION_CLASS_NAMES,
    action: {
      label: translate('auto.store.slices.runtime.status.tryAgain', 'Try again'),
      onClick: () => {
        if (latestAttempt[provider] === attempt) {
          onRetry()
        }
      }
    }
  })
}

export function createSignInRetryRegistry<R>() {
  type Retry = (runners: R) => Promise<void>
  const mounted = new Set<{
    key: string
    retry: (provider: SignInRetryProvider, attempt: number, run: Retry) => void
  }>()

  const createTarget = (key: string) => {
    const waiting = new Map<SignInRetryProvider, { attempt: number; run: Retry }>()
    return (runners: R, roster: RetryRoster) => {
      const retry = (provider: SignInRetryProvider, attempt: number, run: Retry) => {
        if (latestAttempt[provider] !== attempt || roster.rosterFailed) {
          if (waiting.get(provider)?.attempt === attempt) {
            waiting.delete(provider)
          }
          return
        }
        if (roster[`${provider}AccountsLoaded`]) {
          waiting.delete(provider)
          void run(runners)
        } else {
          waiting.set(provider, { attempt, run })
        }
      }
      const pane = { key, retry }
      mounted.add(pane)
      waiting.forEach(({ attempt, run }, provider) => retry(provider, attempt, run))
      return () => void mounted.delete(pane)
    }
  }

  const show = (
    provider: SignInRetryProvider,
    key: string,
    attempt: number | null,
    title: string,
    run: Retry
  ) => {
    if (attempt !== null) {
      showSignInClosedEarlyToast(provider, attempt, title, () =>
        [...mounted].findLast((pane) => pane.key === key)?.retry(provider, attempt, run)
      )
    }
  }

  return { createTarget, show }
}
