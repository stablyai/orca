import { parseGitHubIssueOrPRLink } from '../../../shared/github/repositories/links'
import { githubRepoIdentityKey } from '../../../shared/github/repositories/repository-identity-key'
import type { Repo } from '../../../shared/repository/repo-types'
import { composeWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import { workspaceMetadataSetRow } from '../../../shared/worktree/metadata/workspace-metadata-set'
import type { WorkspaceAttachment } from '../../../shared/worktree/types'
import { getRepoRoutingConnectionId } from '../../../shared/execution-host/execution-host'
import type { Store } from '../../persistence/loading-store/store'
import { getLocalProjectGhExecOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import type { RuntimeEventsPart } from '../../runtime/events/runtime-events-part'
import type { WorkspaceLookupsPart } from '../../runtime/workspaces/catalog/workspace-lookups-part'
import { installGitHubIssueLinkTitleFill } from './github-issue-link-title-fill'

function sameIssueUrl(left: string, right: string): boolean {
  const a = parseGitHubIssueOrPRLink(left)
  const b = parseGitHubIssueOrPRLink(right)
  return (
    a !== null &&
    b !== null &&
    a.type === b.type &&
    a.number === b.number &&
    githubRepoIdentityKey(a.slug) === githubRepoIdentityKey(b.slug)
  )
}

/** Reads a link's issue the way its display does: a URL names its repo; a bare number uses the card's lookup. */
async function readGitHubIssueLinkTitle(
  store: Store,
  repo: Repo,
  link: WorkspaceAttachment
): Promise<string | null> {
  const connectionId = getRepoRoutingConnectionId(repo)
  const options = getLocalProjectGhExecOptions(store, repo)
  const { getGitHubIssueLinkMetadata } = await import('./github-issue-link-metadata')
  if (link.url) {
    const target = parseGitHubIssueOrPRLink(link.url)
    if (target?.type !== 'issue' || target.number !== link.number) {
      return null
    }
    const issue = await getGitHubIssueLinkMetadata(
      repo.path,
      link.number,
      connectionId,
      options,
      target.slug
    )
    return issue && sameIssueUrl(issue.url, link.url) ? issue.title : null
  }
  const issue = await getGitHubIssueLinkMetadata(repo.path, link.number, connectionId, options)
  return issue?.title ?? null
}

export function wireGitHubIssueLinkTitleFill(
  store: Store,
  runtime: {
    parts: {
      catalog: Pick<WorkspaceLookupsPart, 'invalidateResolvedWorktreeCache'>
      events: Pick<RuntimeEventsPart, 'publishWorkspaceMetadataSet'>
    }
  }
): () => void {
  return installGitHubIssueLinkTitleFill({
    store,
    // Background reads never start a stopped WSL distro; the link just stays untitled.
    readIssueTitle: async (repo, link) => {
      const { readGitHubRepoUnlessWslStopped } = await import('../repositories/github-repo-routing')
      return readGitHubRepoUnlessWslStopped(
        store,
        repo,
        () => readGitHubIssueLinkTitle(store, repo, link),
        {
          wake: false
        }
      )
    },
    publish: ({ worktreeId, hostId, meta }) => {
      // Resolved rows embed metadata; refresh them so the next listing read agrees.
      runtime.parts.catalog.invalidateResolvedWorktreeCache()
      // Same turn as the title write, so a listing either read it or carries an older seq.
      const { epoch, seq } = store.parts.scheduling.advanceWorkspaceMetadataCursor()
      runtime.parts.events.publishWorkspaceMetadataSet({
        kind: 'set',
        domain: 'workspaceMetadata',
        hostId,
        epoch,
        seq,
        id: composeWorktreeHostIdentity(hostId, worktreeId),
        repoId: getRepoIdFromWorktreeId(worktreeId),
        worktreeId,
        row: workspaceMetadataSetRow(meta)
      })
    }
  })
}
