import type { IssueSourcePreference } from '../../../shared/repository/repo-types'
import type { GitLabMRUpdate } from '../../../shared/gitlab/gitlab-types'
import { acquire, release } from '../requests/glab-request-admission'
import { classifyGlabError } from '../requests/glab-error-classification'
import { glabHostnameArgs, glabProjectExecOptions } from '../projects/gitlab-project-ref-resolution'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import type { LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import type { ProjectRef } from '../projects/project-ref-parser'
import { encodedProject } from '../projects/project-path-encoding'
import { stripGitLabDraftTitlePrefix } from './merge-request-draft-title'
import { withProjectRef } from './merge-request-project-resolution'
import { refreshGitLabApprovals } from './mr-approval-batch'
import { tryMarkMRReady } from './merge-request-ready'
import {
  codeHostFailure,
  classifiedFailure
} from '../../../shared/source-control/code-host-failure-copy'
import { errorMessage } from '../../../shared/errors/error-message'
import { invalidateReviewLookupsAfterPRMutation } from '../../github/pull-requests/refresh/pr-mutation-review-invalidation'

export async function updateMR(
  repoPath: string,
  iid: number,
  updates: GitLabMRUpdate,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  projectRef?: ProjectRef | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<{ ok: true } | { ok: false; error: string }> {
  return withProjectRef<{ ok: true } | { ok: false; error: string }>(
    repoPath,
    preference,
    connectionId,
    projectRef,
    async (projectRef) => {
      if (
        !updates.approval &&
        !updates.readyForReview &&
        updates.title === undefined &&
        updates.body === undefined &&
        !(updates.addLabels ?? []).some((label) => label.trim()) &&
        !(updates.removeLabels ?? []).some((label) => label.trim())
      ) {
        return { ok: true }
      }
      await acquire()
      let readinessApplied = false
      try {
        if (updates.readyForReview && updates.title !== undefined) {
          return codeHostFailure('gitlab.readyTitleConflict')
        }

        const endpoint = `projects/${encodedProject(projectRef.path)}/merge_requests/${iid}`
        if (updates.approval) {
          if (
            updates.readyForReview ||
            updates.title !== undefined ||
            updates.body !== undefined ||
            (updates.addLabels ?? []).length > 0 ||
            (updates.removeLabels ?? []).length > 0
          ) {
            return {
              ok: false,
              error: 'Approval cannot be combined with other merge request updates'
            }
          }
          // Why: explicit -X POST keeps this out of glab's transient-retry path (gh-idempotency.ts).
          await glabExecFileAsync(
            [
              'api',
              ...glabHostnameArgs(projectRef, connectionId),
              '-X',
              'POST',
              `${endpoint}/${updates.approval}`
            ],
            glabRepoExecOptions(repoPath, connectionId, localGitOptions)
          )
          return { ok: true }
        }
        let title = updates.title?.trim()
        const query = `mutation { mergeRequestSetDraft(input: { projectPath: ${JSON.stringify(projectRef.path)}, iid: ${JSON.stringify(String(iid))}, draft: false }) { mergeRequest { iid } errors } }`
        if (updates.readyForReview) {
          readinessApplied = await tryMarkMRReady(
            [
              'api',
              ...glabHostnameArgs(projectRef, connectionId),
              'graphql',
              '-i',
              '-f',
              `query=${query}`
            ],
            glabProjectExecOptions(repoPath, projectRef, connectionId, localGitOptions),
            iid
          )
        }
        if (updates.readyForReview && !readinessApplied) {
          const response = await glabExecFileAsync(
            ['api', ...glabHostnameArgs(projectRef, connectionId), endpoint],
            glabProjectExecOptions(repoPath, projectRef, connectionId, localGitOptions)
          )
          const currentTitle = (JSON.parse(response.stdout) as { title?: unknown }).title
          if (typeof currentTitle !== 'string') {
            return codeHostFailure('gitlab.mergeRequestTitleUnreadable')
          }
          title = stripGitLabDraftTitlePrefix(currentTitle) ?? undefined
        }

        const fields: string[] = []
        if (title !== undefined) {
          if (!title.trim()) {
            return codeHostFailure('titleRequired')
          }
          fields.push(`title=${title.trim()}`)
        } else if (updates.title !== undefined) {
          return codeHostFailure('titleRequired')
        }
        if (updates.body !== undefined) {
          fields.push(`description=${updates.body}`)
        }
        const addLabels = (updates.addLabels ?? []).filter((label) => label.trim().length > 0)
        const removeLabels = (updates.removeLabels ?? []).filter((label) => label.trim().length > 0)
        if (addLabels.length > 0) {
          fields.push(`add_labels=${addLabels.join(',')}`)
        }
        if (removeLabels.length > 0) {
          fields.push(`remove_labels=${removeLabels.join(',')}`)
        }
        if (fields.length === 0) {
          return { ok: true }
        }

        await glabExecFileAsync(
          [
            'api',
            ...glabHostnameArgs(projectRef, connectionId),
            '-X',
            'PUT',
            endpoint,
            ...fields.flatMap((field) => ['-f', field])
          ],
          glabProjectExecOptions(repoPath, projectRef, connectionId, localGitOptions)
        )
        return { ok: true }
      } catch (err) {
        if (readinessApplied) {
          const metadata = [
            updates.body !== undefined ? 'description' : null,
            [...(updates.addLabels ?? []), ...(updates.removeLabels ?? [])].some((label) =>
              label.trim()
            )
              ? 'labels'
              : null
          ]
            .filter((field) => field !== null)
            .join(' and ')
          return {
            ok: false,
            error: `GitLab marked the merge request ready, but could not confirm the ${metadata} update. Retry only those edits.`
          }
        }
        const msg = errorMessage(err)
        return classifiedFailure(classifyGlabError(msg))
      } finally {
        release()
        // Even a failed write may have landed; later reads must not reuse an answer from before it.
        invalidateReviewLookupsAfterPRMutation(repoPath, connectionId)
        if (updates.approval) {
          await refreshGitLabApprovals(repoPath)
        }
      }
    },
    codeHostFailure('gitlab.projectUnresolved'),
    localGitOptions
  )
}
