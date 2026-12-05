import { githubHostFromIdentityKey } from '../../../../../../shared/github/repositories/repository-identity-key'
import {
  githubReferenceRepo,
  type GitHubRepoReference
} from '../../../../../../shared/github/markdown/github-reference-links'

/** Which `#123` forms a chat links: bare ones to `bareKey`, and `owner/repo#123` on github.com. */
export function nativeChatGitHubReferenceLinks({
  linkBare,
  bareKey,
  bareKeyMissing,
  remoteKey
}: {
  /** The project's "Link bare #numbers in chat" setting. */
  linkBare: boolean
  bareKey: string | null
  /** The project's issue source was looked up and has no GitHub repo. */
  bareKeyMissing: boolean
  remoteKey: string
}): { referenceRepo: GitHubRepoReference | null; linkQualifiedGitHubReferences: boolean } {
  return {
    referenceRepo: linkBare ? githubReferenceRepo(bareKey) : null,
    linkQualifiedGitHubReferences:
      (!linkBare || bareKeyMissing) && !githubHostFromIdentityKey(remoteKey)
  }
}
