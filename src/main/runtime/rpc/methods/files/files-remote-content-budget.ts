import {
  remoteRpcContentBudget,
  remoteRpcResultExceedsContentBudget
} from '../../../../../shared/remote-runtime/rpc/remote-rpc-content-budget'
import type { DirEntry } from '../../../../../shared/file-listing/directory-entry'
import {
  dirListingTooLargeForRemoteMessage,
  type DirEntryPage
} from '../../../../../shared/file-listing/file-dir-page'

export function remoteFileContentBudget(
  clientKind: 'mobile' | 'runtime' | undefined,
  requestId: string | undefined
): number | undefined {
  return clientKind && requestId ? remoteRpcContentBudget(requestId) : undefined
}

/** `maxBytes === undefined` means uncapped: local and in-process callers keep the full listing. */
export function assertDirListingWithinRemoteBudget(
  entries: DirEntry[],
  maxBytes: number | undefined
): DirEntry[] {
  if (maxBytes === undefined || !remoteRpcResultExceedsContentBudget(entries, maxBytes)) {
    return entries
  }
  throw new Error(dirListingTooLargeForRemoteMessage(entries.length))
}

/** Shrinks an oversized page (e.g. long filenames plus timestamps) to fit the byte budget while preserving continuation. */
export function fitDirPageWithinRemoteBudget(
  page: DirEntryPage,
  maxBytes: number | undefined
): DirEntryPage {
  if (maxBytes === undefined || !remoteRpcResultExceedsContentBudget(page.entries, maxBytes)) {
    return page
  }
  if (
    page.entries.length === 0 ||
    remoteRpcResultExceedsContentBudget(page.entries.slice(0, 1), maxBytes)
  ) {
    throw new Error(dirListingTooLargeForRemoteMessage(page.entries.length))
  }
  let lo = 1
  let hi = page.entries.length - 1
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2)
    if (remoteRpcResultExceedsContentBudget(page.entries.slice(0, mid), maxBytes)) {
      hi = mid - 1
    } else {
      lo = mid
    }
  }
  return { ...page, entries: page.entries.slice(0, lo), hasMore: true }
}
