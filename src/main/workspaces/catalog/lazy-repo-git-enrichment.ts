import { memoizeSuccessfulLoad } from '#shared/concurrency/memoize-successful-load'
import type * as RepoGitRemoteIdentityEnrichment from './repo-git-remote-identity-enrichment'
import type * as RepoGitUsernameEnrichment from './repo-git-username-enrichment'

type RemoteIdentityArgs = Parameters<
  typeof RepoGitRemoteIdentityEnrichment.enrichMissingRepoGitRemoteIdentities
>
type UsernameArgs = Parameters<typeof RepoGitUsernameEnrichment.enrichRepoGitUsernames>

let remoteIdentityModule: typeof RepoGitRemoteIdentityEnrichment | null = null
const loadRemoteIdentityModule = memoizeSuccessfulLoad(() =>
  import('./repo-git-remote-identity-enrichment').then((mod) => {
    remoteIdentityModule = mod
    return mod
  })
)
let usernameModule: typeof RepoGitUsernameEnrichment | null = null
const loadUsernameModule = memoizeSuccessfulLoad(() =>
  import('./repo-git-username-enrichment').then((mod) => {
    usernameModule = mod
    return mod
  })
)

export function scheduleMissingRepoGitRemoteIdentityEnrichment(...args: RemoteIdentityArgs): void {
  if (remoteIdentityModule) {
    remoteIdentityModule.enrichMissingRepoGitRemoteIdentities(...args)
    return
  }
  void loadRemoteIdentityModule()
    .then((mod) => mod.enrichMissingRepoGitRemoteIdentities(...args))
    .catch((error: unknown) => {
      console.error('[repo-remote-identity] Failed to load git remote identity enrichment:', error)
    })
}

/** Nothing is due before a list call has loaded the module and set the first deadlines. */
export function refreshDueRepoGitRemoteIdentities(
  ...args: Parameters<typeof RepoGitRemoteIdentityEnrichment.refreshDueRepoGitRemoteIdentities>
): void {
  remoteIdentityModule?.refreshDueRepoGitRemoteIdentities(...args)
}

export function scheduleRepoGitUsernameEnrichment(...args: UsernameArgs): void {
  if (usernameModule) {
    usernameModule.enrichRepoGitUsernames(...args)
    return
  }
  void loadUsernameModule()
    .then((mod) => mod.enrichRepoGitUsernames(...args))
    .catch((error: unknown) => {
      console.error('[repo-username] Failed to load git username enrichment:', error)
    })
}
