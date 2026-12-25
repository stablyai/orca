import type { RuntimeServerDirectoryListing } from '../../../../../shared/rpc-contract/filesystem/file-rpc-results'
import { sortDirEntries } from '../../../../../shared/file-listing/file-name-sort'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'

export async function browseRuntimeServerDirectory(
  environmentId: string,
  path: string,
  /** `wake`: the user opened or navigated this listing, so it may boot an idle-stopped WSL host. */
  options: { wake?: true } = {}
): Promise<RuntimeServerDirectoryListing> {
  const listing = await callRuntimeRpc(
    { kind: 'environment', environmentId },
    'files.browseServerDir',
    { path },
    { timeoutMs: 15_000, ...options }
  )
  return { ...listing, entries: sortDirEntries(listing.entries) }
}
