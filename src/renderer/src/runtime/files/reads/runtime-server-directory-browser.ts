import type { DirEntry } from '../../../../../shared/file-listing/directory-entry'
import type { FilesystemPathFlavor } from '../../../../../shared/file-access/filesystem-path-flavor'
import type { HostDirectoryPageRequest } from '../../../../../shared/file-listing/host-directory-browse'
import { sortDirEntries } from '../../../../../shared/file-listing/file-name-sort'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'

export type RuntimeServerDirectoryListing = {
  resolvedPath: string
  entries: DirEntry[]
  pathFlavor: FilesystemPathFlavor
  total?: number
  hasMore?: boolean
}

/** With `page`, a host that pages answers one page; an older host ignores it and lists everything. */
export async function browseRuntimeServerDirectory(
  environmentId: string,
  path: string,
  page?: HostDirectoryPageRequest
): Promise<RuntimeServerDirectoryListing> {
  const listing = await callRuntimeRpc<RuntimeServerDirectoryListing>(
    { kind: 'environment', environmentId },
    'files.browseServerDir',
    { path, ...page },
    { timeoutMs: 15_000 }
  )
  // Why: hosts that page always sort; hosts from before #11576 may not, so only unpaged replies are sorted here.
  return listing.hasMore === undefined
    ? { ...listing, entries: sortDirEntries(listing.entries) }
    : listing
}
