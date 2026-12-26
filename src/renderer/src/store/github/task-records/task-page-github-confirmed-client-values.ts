import type { TaskPageGitHubRepoKey } from './task-page-github-work-item-registry-types'
import type { GitHubRepositoryIdentity as GitHubOwnerRepo } from '../../../../../shared/github/repositories/repository-identity'
import { githubRepoIdentityKey } from '../../../../../shared/github/repositories/repository-identity-key'
import { taskPageGitHubLastConfirmedKey } from './task-page-github-work-item-mutation-keys'

const lastConfirmedClientValues = new Map<
  string,
  { value: unknown; ownerRepo?: GitHubOwnerRepo | null }
>()

export function getLastConfirmedClientValue(
  sourceScope: string | null,
  repoKey: TaskPageGitHubRepoKey,
  itemId: string,
  family: string,
  ownerRepo?: GitHubOwnerRepo | null
): unknown {
  const entry = lastConfirmedClientValues.get(
    taskPageGitHubLastConfirmedKey(sourceScope, repoKey, itemId, family)
  )
  if (
    ownerRepo !== undefined &&
    entry?.ownerRepo &&
    (!ownerRepo || githubRepoIdentityKey(ownerRepo) !== githubRepoIdentityKey(entry.ownerRepo))
  ) {
    return undefined
  }
  return entry?.value
}
export function setLastConfirmedClientValue(
  sourceScope: string | null,
  repoKey: TaskPageGitHubRepoKey,
  itemId: string,
  family: string,
  value: unknown,
  ownerRepo?: GitHubOwnerRepo | null
): void {
  lastConfirmedClientValues.set(
    taskPageGitHubLastConfirmedKey(sourceScope, repoKey, itemId, family),
    { value, ownerRepo }
  )
}
export function deleteLastConfirmedClientValue(
  sourceScope: string | null,
  repoKey: TaskPageGitHubRepoKey,
  itemId: string,
  family: string,
  ownerRepo?: GitHubOwnerRepo | null
): void {
  if (
    ownerRepo !== undefined &&
    getLastConfirmedClientValue(sourceScope, repoKey, itemId, family, ownerRepo) === undefined
  ) {
    return
  }
  lastConfirmedClientValues.delete(
    taskPageGitHubLastConfirmedKey(sourceScope, repoKey, itemId, family)
  )
}
export function clearLastConfirmedClientValues(): void {
  lastConfirmedClientValues.clear()
}
