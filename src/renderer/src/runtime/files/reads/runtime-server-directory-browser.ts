import type { RuntimeServerDirectoryListing } from '#shared/rpc-contract/filesystem/file-rpc-results'
import { sortDirEntries } from '#shared/file-listing/file-name-sort'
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

export function createRuntimeServerDirectory(
  environmentId: string,
  parentPath: string,
  name: string
): Promise<{ createdPath: string }> {
  return callRuntimeRpc(
    { kind: 'environment', environmentId },
    'files.createServerDir',
    { parentPath, name },
    { timeoutMs: 15_000, wake: true }
  )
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
