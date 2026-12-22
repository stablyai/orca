import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import type { GitLabMRFile, GitLabMRFileContents } from '../../../shared/gitlab/gitlab-types'
import { encodedProject } from '../projects/project-path-encoding'
import { glabHostnameArgs, glabRepoExecOptions } from '../projects/gitlab-project-ref-resolution'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { isMaxBufferOverflowError } from '../../git/command-runner/process-capture/max-buffer-overflow'
import type { LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import type { ProjectRef } from '../projects/project-ref-parser'
import { acquire, release } from '../requests/glab-request-admission'
import { withProjectRef } from './merge-request-project-resolution'

const GITLAB_RAW_CONTENT_MAX_BUFFER_BYTES = 8 * 1024 * 1024

type RefContent = { content: string; isBinary: boolean; tooLarge?: true }

const EMPTY_SIDE: RefContent = { content: '', isBinary: false }

async function readFileAtRef(
  repoPath: string,
  projectRef: ProjectRef,
  path: string,
  ref: string,
  connectionId: string | null | undefined,
  localGitOptions: LocalGitExecOptions
): Promise<RefContent> {
  try {
    const { stdout } = await glabExecFileAsync(
      [
        'api',
        ...glabHostnameArgs(projectRef, connectionId),
        `projects/${encodedProject(projectRef.path)}/repository/files/${encodeURIComponent(path)}/raw?ref=${encodeURIComponent(ref)}`
      ],
      {
        ...glabRepoExecOptions(repoPath, connectionId, localGitOptions),
        maxBuffer: GITLAB_RAW_CONTENT_MAX_BUFFER_BYTES
      }
    )
    return stdout.slice(0, 2048).includes('\u0000')
      ? { content: '', isBinary: true }
      : { content: stdout, isBinary: false }
  } catch (error) {
    // The capture runner reports maxBuffer as outputTruncated, not as ENOBUFS.
    if (
      isMaxBufferOverflowError(error) ||
      (error instanceof Error && 'outputTruncated' in error && error.outputTruncated === true)
    ) {
      return { content: '', isBinary: false, tooLarge: true }
    }
    // Empty text here would show the whole file as added or deleted.
    throw error
  }
}

export async function getMRFileContents(
  repoPath: string,
  args: {
    projectRef?: ProjectRef | null
    path: string
    oldPath?: string
    status: GitLabMRFile['status']
    /** diff_refs.base_sha: the merge base GitLab diffs from, not the target branch tip. */
    baseSha: string
    headSha: string
  },
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitLabMRFileContents> {
  const unresolved = new Error('GitLab project could not be resolved for this repository.')
  const contents = await withProjectRef<GitLabMRFileContents | null>(
    repoPath,
    preference,
    connectionId,
    args.projectRef,
    async (projectRef) => {
      await acquire()
      try {
        const read = (path: string, ref: string) =>
          readFileAtRef(repoPath, projectRef, path, ref, connectionId, localGitOptions)
        const reads = [
          args.status === 'added'
            ? Promise.resolve(EMPTY_SIDE)
            : read(args.oldPath ?? args.path, args.baseSha),
          args.status === 'removed' ? Promise.resolve(EMPTY_SIDE) : read(args.path, args.headSha)
        ] as const
        // A failed side must not free the admission slot while the other read still runs.
        await Promise.allSettled(reads)
        const [original, modified] = await Promise.all(reads)
        return {
          original: original.content,
          modified: modified.content,
          originalIsBinary: original.isBinary,
          modifiedIsBinary: modified.isBinary,
          ...(original.tooLarge ? { originalTooLarge: true } : {}),
          ...(modified.tooLarge ? { modifiedTooLarge: true } : {})
        }
      } finally {
        release()
      }
    },
    null,
    localGitOptions
  )
  if (!contents) {
    throw unresolved
  }
  return contents
}
