import type { RuntimeServerDirectoryListing } from '#shared/rpc-contract/filesystem/file-rpc-results'
import type { HostDirectoryPageRequest } from '#shared/file-listing/host-directory-browse'
import { sortDirEntries } from '#shared/file-listing/file-name-sort'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'

export async function browseRuntimeServerDirectory(
  environmentId: string,
  path: string,
  /** `wake`: the user opened or navigated this listing, so it may boot an idle-stopped WSL host. */
  options: { wake?: true } = {},
  /** A host that predates paging ignores it and lists every entry. */
  page?: HostDirectoryPageRequest
): Promise<RuntimeServerDirectoryListing> {
  const listing = await callRuntimeRpc(
    { kind: 'environment', environmentId },
    'files.browseServerDir',
    { path, ...page },
    { timeoutMs: 15_000, ...options }
  )
  // The next page starts after the host's last entry, so a page keeps the host's order.
  return listing.hasMore === undefined
    ? { ...listing, entries: sortDirEntries(listing.entries) }
    : listing
}

/** A typed path's trailing space is a slip unless the host really has a folder with that name. */
export async function withoutStrayTrailingSpaceOnHost(
  environmentId: string | null,
  path: string
): Promise<string> {
  const trimmed = path.trimEnd()
  if (trimmed === path || !environmentId) {
    return trimmed
  }
  try {
    // Hosts trim the path they list; the final separator keeps the space inside it.
    await browseRuntimeServerDirectory(environmentId, `${path}/`, { wake: true })
    return path
  } catch {
    return trimmed
  }
}
