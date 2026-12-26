// Tells one listener which worktrees a WSL host listed, from the answers the windows already ask for.
import type { RuntimeRpcResponse } from '../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import {
  isWslHostRuntimeEnvironment,
  type OrcadDeploymentLink
} from '../../shared/remote-runtime/host-catalog/runtime-environments'
import { isPlainRecord } from '../../shared/validation/plain-record'

/** `isNameAutomatic`: the host says nobody named it; an older host that doesn't say counts as named. */
export type ListedHostWorktree = {
  id: string
  path: string
  branch: string
  isNameAutomatic: boolean
  /** Git still registers it, but its folder was not there when the host last looked. */
  isFolderMissing: boolean
}

export type HostWorktreeListing = {
  environmentId: string
  repoId: string
  worktrees: ListedHostWorktree[]
}

let listener: ((listing: HostWorktreeListing) => void) | null = null

export function setWslHostWorktreeListingListener(next: typeof listener): void {
  listener = next
}

export function noteWslHostWorktreeListing(
  environment: { id: string; orcadDeployment?: OrcadDeploymentLink | null },
  method: string,
  response: RuntimeRpcResponse<unknown>
): void {
  if (
    !listener ||
    method !== 'worktree.detectedList' ||
    !isWslHostRuntimeEnvironment(environment)
  ) {
    return
  }
  const listing = readHostWorktreeListing(environment.id, response)
  if (listing) {
    listener(listing)
  }
}

export function readHostWorktreeListing(
  environmentId: string,
  response: RuntimeRpcResponse<unknown>
): HostWorktreeListing | null {
  if (!response.ok) {
    return null
  }
  const { result } = response
  // Only Git's own fresh answer counts: a fallback repeats saved rows whose folder may be gone.
  if (
    !isPlainRecord(result) ||
    result.authoritative !== true ||
    result.source !== 'git' ||
    typeof result.repoId !== 'string' ||
    !Array.isArray(result.worktrees)
  ) {
    return null
  }
  return {
    environmentId,
    repoId: result.repoId,
    worktrees: result.worktrees.flatMap((row): ListedHostWorktree[] =>
      isPlainRecord(row) && typeof row.id === 'string' && typeof row.path === 'string'
        ? [
            {
              id: row.id,
              path: row.path,
              branch: typeof row.branch === 'string' ? row.branch : '',
              isNameAutomatic: row.displayNameMode === 'automatic',
              isFolderMissing: row.prunable === true
            }
          ]
        : []
    )
  }
}
