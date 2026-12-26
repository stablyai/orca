import { WORKSPACE_RECORD_DOMAINS } from '../../../persistence/profile-save-domains'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

/** Every unread write (window, phone, CLI, activation) lands in a workspace record; activity stamps that keep the flags are skipped. */
export function watchUnreadStateWrites(
  store: RuntimeStore | null,
  listener: () => void
): () => void {
  return (
    store?.onStateWritten?.((domains, options) => {
      if (!options?.preservesUnreadState && writesWorkspaceRecords(domains)) {
        listener()
      }
    }) ?? (() => {})
  )
}

function writesWorkspaceRecords(domains: readonly string[] | undefined): boolean {
  return domains === undefined || WORKSPACE_RECORD_DOMAINS.some((d) => domains.includes(d))
}
