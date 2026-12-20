import { fetchAllGitLabPages } from '../requests/gitlab-paginated-list'
import type { MRComment } from '../../../shared/gitlab/gitlab-types'
import { viewerAuthorship } from '../../source-control/comment-viewer-authorship'
import { readGlabViewer } from '../requests/gitlab-auth-and-rate-limit'
import { encodedProject } from '../projects/project-path-encoding'
import { glabHostnameArgs, glabRepoExecOptions } from '../projects/gitlab-project-ref-resolution'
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
    old_path?: string | null
    new_path?: string | null
    old_line?: number | null
    new_line?: number | null
    line_range?: {
      start?: { type?: string; new_line?: number }
      end?: { type?: string; new_line?: number }
    }
  } | null
}

export type GitLabRawDiscussion = {
  id?: string
  individual_note?: boolean
  notes?: GitLabRawNote[]
}

function flattenDiscussions(
  discussions: GitLabRawDiscussion[],
  viewerUsername: string | null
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
      const range = note.position?.line_range
      const startLine = range?.start?.new_line
      const endLine = range?.end?.new_line
      const hasNewRange =
        range?.start?.type !== 'old' &&
        range?.end?.type !== 'old' &&
        typeof startLine === 'number' &&
        typeof endLine === 'number' &&
        Number.isSafeInteger(startLine) &&
        Number.isSafeInteger(endLine) &&
        startLine > 0 &&
        endLine >= startLine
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
        ...(hasNewRange
          ? { line: endLine, startLine }
          : typeof line === 'number'
            ? { line }
            : {})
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
  markViewer = true
): Promise<MRComment[]> {
  const resource = type === 'mr' ? 'merge_requests' : 'issues'
  const hostArgs = glabHostnameArgs(projectRef, connectionId)
  const options = glabRepoExecOptions(repoPath, connectionId, localGitOptions)
  const [discussions, viewerUsername] = await Promise.all([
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
      : null
  ])
  return flattenDiscussions(discussions, viewerUsername)
}
