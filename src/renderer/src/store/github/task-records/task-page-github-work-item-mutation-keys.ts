import type {
  TaskPageGitHubListFamily,
  TaskPageGitHubMutationKey,
  TaskPageGitHubRepoKey
} from './task-page-github-work-item-registry-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

/** Two hosts can list one repo.id, so a row's identity needs the host that returned it. */
export function taskPageGitHubRepoKey(row: {
  repoId: string
  repoHostId?: ExecutionHostId
}): TaskPageGitHubRepoKey {
  const key = row.repoHostId ? `${row.repoId}\u0001${row.repoHostId}` : row.repoId
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: this and the parser below are the only constructors of the brand.
  return key as TaskPageGitHubRepoKey
}

export function parseTaskPageGitHubItemKey(itemKey: string): {
  repoKey: TaskPageGitHubRepoKey
  itemId: string
} {
  const separator = itemKey.indexOf('\0')
  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: item keys are built by taskPageGitHubItemKey from a branded repo key.
    repoKey: itemKey.slice(0, separator) as TaskPageGitHubRepoKey,
    itemId: itemKey.slice(separator + 1)
  }
}

export function splitTaskPageGitHubRepoKey(repoKey: TaskPageGitHubRepoKey): {
  repoId: string
  repoHostId?: ExecutionHostId
} {
  const [repoId = '', host] = repoKey.split('\u0001')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the host half was written from a row's ExecutionHostId.
  return { repoId, ...(host ? { repoHostId: host as ExecutionHostId } : {}) }
}

export function taskPageGitHubItemKey(repoKey: TaskPageGitHubRepoKey, itemId: string): string {
  return `${repoKey}\0${itemId}`
}
export function serializeTaskPageGitHubMutationKey(key: TaskPageGitHubMutationKey): string {
  return `${key.sourceScope ?? ''}\0${key.repoKey}\0${key.itemId}\0${key.opKey}`
}
export function taskPageGitHubSnapshotKey(
  sourceScope: string | null,
  repoKey: TaskPageGitHubRepoKey,
  itemId: string,
  family: TaskPageGitHubListFamily
): string {
  return `${sourceScope ?? ''}\0${repoKey}\0${itemId}\0${family}`
}
export function taskPageGitHubLastConfirmedKey(
  sourceScope: string | null,
  repoKey: TaskPageGitHubRepoKey,
  itemId: string,
  family: string
): string {
  return `${sourceScope ?? ''}\0${repoKey}\0${itemId}\0${family}`
}
export function taskPageGitHubFamilyDirtyKey(itemKey: string, family: string): string {
  return `${itemKey}\0${family}`
}
export function taskPageGitHubListOpKey(
  family: TaskPageGitHubListFamily,
  logins: readonly string[]
): string {
  const normalized = logins.map((login) => login.toLowerCase()).sort()
  if (normalized.length === 1) {
    return `${family}:${normalized[0]}`
  }
  return `${family}:batch:${normalized.join(',')}`
}
