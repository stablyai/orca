import type { IssueSourcePreference } from '#shared/repository/repo-types'
import type { GitLabMRUpdate, GitLabMRUpdateResult } from '#shared/gitlab/gitlab-types'
import { acquire, release } from '../requests/glab-request-admission'
import { classifyGlabError } from '../requests/glab-error-classification'
import { glabHostnameArgs, glabProjectExecOptions } from '../projects/gitlab-project-ref-resolution'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import type { LocalGitExecOptions } from '../projects/gitlab-known-host-probe'
import type { ProjectRef } from '../projects/project-ref-parser'
import { encodedProject } from '../projects/project-path-encoding'
import { stripGitLabDraftTitlePrefix } from './merge-request-draft-title'
import { resolveExactGitLabReviewProject, withProjectRef } from './merge-request-project-resolution'
import { refreshGitLabApprovals } from './mr-approval-batch'
import { mergeRequestSetDraft } from './merge-request-ready'
import { codeHostFailure, classifiedFailure } from '#shared/source-control/code-host-failure-copy'
import { errorMessage } from '#shared/errors/error-message'
import { invalidateReviewLookupsAfterPRMutation } from '../../github/pull-requests/refresh/pr-mutation-review-invalidation'
import {
  DESCRIPTION_NOT_SAVED,
  mergeDescriptionEdit
} from '../../github/work-items/description-merge'

export async function updateMR(
  repoPath: string,
  iid: number,
  updates: GitLabMRUpdate,
  preference?: IssueSourcePreference,
  connectionId?: string | null,
  projectRef?: ProjectRef | null,
  localGitOptions: LocalGitExecOptions = {}
): Promise<GitLabMRUpdateResult> {
  if (updates.draft) {
    if (
      updates.readyForReview ||
      updates.title !== undefined ||
      updates.body !== undefined ||
      updates.addLabels !== undefined ||
      updates.removeLabels !== undefined
    ) {
      return { ok: false, error: 'Marking a merge request as draft must be a separate update.' }
    }
    projectRef = await resolveExactGitLabReviewProject(
      repoPath,
      projectRef,
      connectionId,
      localGitOptions
    )
    if (!projectRef) {
      return codeHostFailure('gitlab.projectUnresolved')
    }
  }
  return withProjectRef<GitLabMRUpdateResult>(
    repoPath,
    preference,
    connectionId,
    projectRef,
    async (projectRef) => {
      if (
        !updates.draft &&
        !updates.approval &&
        !updates.readyForReview &&
        updates.title === undefined &&
        updates.body === undefined &&
        !(updates.addLabels ?? []).some((label) => label.trim()) &&
        !(updates.removeLabels ?? []).some((label) => label.trim())
      ) {
        return { ok: true }
      }
      let slotTaken = false
      let readinessApplied = false
      let bodySent = false
      try {
        await acquire()
        slotTaken = true
        if (updates.readyForReview && updates.title !== undefined) {
          return codeHostFailure('gitlab.readyTitleConflict')
        }

        const apiArgs = [
          'api',
          ...glabHostnameArgs(projectRef, repoPath, connectionId, localGitOptions)
        ]
        const execOptions = glabProjectExecOptions(
          repoPath,
          projectRef,
          connectionId,
          localGitOptions
        )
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
            [...apiArgs, '-X', 'POST', `${endpoint}/${updates.approval}`],
            execOptions
          )
          return { ok: true }
        }
        const { baseBody, unconfirmedBodies } = updates
        let { body } = updates
        let result: GitLabMRUpdateResult = { ok: true }
        if (body !== undefined && baseBody !== undefined) {
          const { stdout } = await glabExecFileAsync([...apiArgs, endpoint], execOptions)
          const current: { description?: string | null } = JSON.parse(stdout)
          const edit = { body, baseBody, unconfirmedBodies }
          const merged = await mergeDescriptionEdit(edit, current.description ?? '')
          if (merged === null) {
            result = { ok: false, error: DESCRIPTION_NOT_SAVED, bodyNotSent: true }
          }
          body = merged ?? undefined
        }
        let title = updates.title?.trim()
        if (updates.readyForReview || updates.draft) {
          const draft = updates.draft === true
          const query = `mutation { mergeRequestSetDraft(input: { projectPath: ${JSON.stringify(projectRef.path)}, iid: ${JSON.stringify(String(iid))}, draft: ${draft} }) { mergeRequest { iid${draft ? ' draft' : ''} } errors } }`
          const applied = await mergeRequestSetDraft(
            [...apiArgs, 'graphql', '-i', '-f', `query=${query}`],
            { ...execOptions, idempotent: false },
            iid,
            draft
          )
          if (draft) {
            return applied
              ? { ok: true }
              : {
                  ok: false,
                  error: 'This GitLab instance does not support marking a merge request as draft.'
                }
          }
          readinessApplied = applied
        }
        if (updates.readyForReview && !readinessApplied) {
          const response = await glabExecFileAsync([...apiArgs, endpoint], execOptions)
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
        if (body !== undefined) {
          fields.push(`description=${body}`)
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
          return result
        }

        bodySent = body !== undefined
        await glabExecFileAsync(
          [...apiArgs, '-X', 'PUT', endpoint, ...fields.flatMap((field) => ['-f', field])],
          execOptions
        )
        return result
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
        const failure = classifiedFailure(classifyGlabError(msg))
        return updates.body === undefined || bodySent ? failure : { ...failure, bodyNotSent: true }
      } finally {
        if (slotTaken) {
          release()
        }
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
