import { Suspense } from 'react'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useAccountLink } from './account-link-open'

const AccountLinkDialog = lazyWithRetry(() =>
  import('./AccountLinkDialog').then((module) => ({ default: module.AccountLinkDialog }))
)

/** At the app root: Slack and Teams open it too. */
export function AccountLinkMount(): React.JSX.Element | null {
  const link = useAccountLink()
  return link ? (
    <Suspense fallback={null}>
      <AccountLinkDialog key={link.team ? link.team.id : link.pressed} link={link} />
    </Suspense>
  ) : null
}
