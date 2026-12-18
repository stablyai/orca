import type { AccountsSnapshot } from '../../accounts/accounts-snapshot'

export type UsageWidgetSyncProps = {
  /** Home's desktops and their live usage. */
  data: {
    sortedHostCatalog: readonly { id: string; name: string }[]
    /** True once the desktop list was actually read; a failed read must not look like no desktops. */
    hostCatalogAuthoritative: boolean
    accountsByHost: Readonly<Record<string, AccountsSnapshot>>
  }
}

// Platforms without a home screen usage widget do nothing.
export function UsageWidgetSync(_props: UsageWidgetSyncProps): null {
  return null
}
