import { fetchAllGitLabPages } from '../requests/gitlab-paginated-list'
import type { MRComment } from '../../../shared/gitlab/gitlab-types'
import { viewerAuthorship } from '../../source-control/comment-viewer-authorship'
import { readGlabViewer } from '../requests/gitlab-auth-and-rate-limit'
import { encodedProject } from '../projects/project-path-encoding'
import { glabHostnameArgs, glabProjectExecOptions } from '../projects/gitlab-project-ref-resolution'
import type { LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import type { ProjectRef } from '../projects/project-ref-parser'

// Flatten discussion notes for the conversation, excluding system-generated activity.

type GitLabRawNote = {
  id?: number
  body?: string
  author?: { username?: string | null; avatar_url?: string | null; state?: string } | null
  created_at?: string
  system?: boolean
  resolvable?: boolean
  resolved?: boolean
  position?: {
    head_sha?: string | null
    old_path?: string | null
    new_path?: string | null
    old_line?: number | null
    new_line?: number | null
    line_range?: {
      start?: { type?: string | null; new_line?: number | null } | null
      end?: { new_line?: number | null } | null
    } | null
  } | null
}

export type GitLabRawDiscussion = {
  id?: string
  individual_note?: boolean
  notes?: GitLabRawNote[]
}

function newSideRangeStart(position: GitLabRawNote['position']): number | undefined {
  const line = position?.new_line
  const start = position?.line_range?.start
  // Older GitLab moves new_line to a new head but leaves line_range on the old lines.
  if (!line || position.line_range?.end?.new_line !== line || start?.type === 'old') {
    return undefined
  }
  return start?.new_line && start.new_line < line ? start.new_line : undefined
}

function flattenDiscussions(
  discussions: GitLabRawDiscussion[],
  viewerUsername: string | null,
  mrHeadSha: string | undefined
): MRComment[] {
  const out: MRComment[] = []
  for (const discussion of discussions) {
    const notes = discussion.notes ?? []
    // GitLab also assigns discussion IDs to standalone comments that cannot be resolved.
    const threadId = discussion.individual_note ? undefined : discussion.id
    for (const note of notes) {
      if (note.system === true) {
        continue
      }
      // Why: notes on removed lines set only old_line; GitHub LEFT threads also report old-file lines.
      const path = note.position?.new_path ?? note.position?.old_path
      const line = note.position?.new_line ?? note.position?.old_line
      const onRemovedLine =
        typeof note.position?.old_line === 'number' && note.position.new_line == null
      const startLine = newSideRangeStart(note.position)
      // GitLab moves a note's position to each new head until its code changes, then leaves it behind.
      const positionHeadSha = note.position?.head_sha
      const isOutdated = Boolean(mrHeadSha && positionHeadSha && positionHeadSha !== mrHeadSha)
      out.push({
        id: note.id ?? 0,
        author: note.author?.username ?? 'unknown',
        authorAvatarUrl: note.author?.avatar_url ?? '',
        body: note.body ?? '',
        createdAt: note.created_at ?? '',
        url: '',
        isBot: note.author?.state === 'bot',
        ...viewerAuthorship(note.author?.username, viewerUsername),
        ...(threadId ? { threadId } : {}),
        ...(threadId && note.resolvable === true ? { isResolved: note.resolved === true } : {}),
        ...(path ? { path } : {}),
        ...(isOutdated ? { isOutdated } : {}),
        ...(onRemovedLine ? { side: 'LEFT' as const } : {}),
        ...(typeof line === 'number' ? { line } : {}),
        ...(startLine ? { startLine } : {})
      })
    }
  }
  return out.sort((a, b) => (a.createdAt ?? '').localeCompare(b.createdAt ?? ''))
}

export async function fetchDiscussionComments(
  repoPath: string,
  projectRef: ProjectRef,
  type: 'issue' | 'mr',
  iid: number,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {},
  markViewer = true,
  mrHeadSha?: Promise<string | undefined>
): Promise<MRComment[]> {
  const resource = type === 'mr' ? 'merge_requests' : 'issues'
  const hostArgs = glabHostnameArgs(projectRef, repoPath, connectionId, localGitOptions)
  const options = glabProjectExecOptions(repoPath, projectRef, connectionId, localGitOptions)
  const [discussions, viewerUsername, headSha] = await Promise.all([
    fetchAllGitLabPages<GitLabRawDiscussion>(
      repoPath,
      projectRef,
      `projects/${encodedProject(projectRef.path)}/${resource}/${iid}/discussions`,
      connectionId,
      localGitOptions
    ),
    // Notes carry no authorship flag, so ask the reading account who it is.
    markViewer
      ? readGlabViewer(hostArgs, options).then(
          ({ username }) => (typeof username === 'string' ? username : null),
          () => null
        )
      : null,
    mrHeadSha
  ])
  return flattenDiscussions(discussions, viewerUsername, headSha)
}
