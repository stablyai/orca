import type { Repo } from '../../../shared/repository/repo-types'
import { composeWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '../../../shared/worktree/id'
import {
  workspaceMetadataSetRow,
  type WorkspaceMetadataSet
} from '../../../shared/worktree/metadata/workspace-metadata-set'
import type { WorkspaceAttachment } from '../../../shared/worktree/types'
import { getRepoRoutingConnectionId } from '../../../shared/execution-host/execution-host'
import type { Store } from '../../persistence/loading-store/store'
import { getLocalProjectGhExecOptions } from '../../workspaces/execution-host/project-runtime-git-options'
import { installGitHubIssueLinkTitleFill } from './github-issue-link-title-fill'

const GITHUB_ISSUE_PATH = /^\/([^/]+)\/([^/]+)\/issues\/(\d+)$/

function normalizeGitHubIssueHost(hostname: string): string {
  const lower = hostname.toLowerCase()
  return lower === 'www.github.com' ? 'github.com' : lower
}

export function sameIssueUrl(left: string, right: string): boolean {
  try {
    const a = new URL(left)
    const b = new URL(right)
    return (
      normalizeGitHubIssueHost(a.hostname) === normalizeGitHubIssueHost(b.hostname) &&
      a.pathname.replace(/\/+$/, '').toLowerCase() === b.pathname.replace(/\/+$/, '').toLowerCase()
    )
  } catch {
    return false
  }
}

export function parseGitHubIssueLinkUrl(
  rawUrl: string
): { owner: string; repo: string; number: number; host: string } | null {
  const url = new URL(rawUrl)
  const route = GITHUB_ISSUE_PATH.exec(url.pathname.replace(/\/+$/, ''))
  if (!route) {
    return null
  }
  return {
    owner: route[1],
    repo: route[2],
    number: Number(route[3]),
    host: normalizeGitHubIssueHost(url.hostname)
  }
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
    const parsed = parseGitHubIssueLinkUrl(link.url)
    if (!parsed || parsed.number !== link.number) {
      return null
    }
    const issue = await getGitHubIssueLinkMetadata(repo.path, link.number, connectionId, options, {
      owner: parsed.owner,
      repo: parsed.repo,
      host: parsed.host
    })
    return issue && sameIssueUrl(issue.url, link.url) ? issue.title : null
  }
  const issue = await getGitHubIssueLinkMetadata(repo.path, link.number, connectionId, options)
  return issue?.title ?? null
}

export function wireGitHubIssueLinkTitleFill(
  store: Store,
  runtime: {
    invalidateResolvedWorktreeCache: () => void
    publishWorkspaceMetadataSet: (set: WorkspaceMetadataSet) => void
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
      runtime.invalidateResolvedWorktreeCache()
      // Same turn as the title write, so a listing either read it or carries an older seq.
      const { epoch, seq } = store.parts.scheduling.advanceWorkspaceMetadataCursor()
      runtime.publishWorkspaceMetadataSet({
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
