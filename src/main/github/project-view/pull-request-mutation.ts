import { githubBodyImageUrls, githubBodyMediaHeaders } from '../attachments/body-image-urls'
import { assertPositiveInt, validateSlugArgs } from './project-argument-validation'
import { projectGhExecOptions } from './project-host-execution'
import { runRest } from './project-rest'
import type { GitHubProjectMutationResult } from '../../../shared/github/projects/project-result-types'
import type { UpdatePullRequestBySlugArgs } from '../../../shared/github/projects/project-request-types'

export async function updatePullRequestBySlug(
  args: UpdatePullRequestBySlugArgs
): Promise<GitHubProjectMutationResult> {
  const slug = validateSlugArgs(args.owner, args.repo)
  if (!slug.ok) {
    return slug
  }
  const number = assertPositiveInt(args.number, 'number')
  if (!number.ok) {
    return { ok: false, error: number.error }
  }
  if (!args.updates || typeof args.updates !== 'object') {
    return {
      ok: false,
      error: { type: 'validation_error', message: 'Updates required.', reason: 'updates_required' }
    }
  }
  const payload: { title?: string; body?: string; state?: string } = {}
  const patchArgs: string[] = [
    '-X',
    'PATCH',
    `repos/${args.owner}/${args.repo}/pulls/${args.number}`
  ]
  let fieldCount = 0
  if (args.updates.title !== undefined) {
    payload.title = args.updates.title
    fieldCount++
  }
  if (args.updates.body !== undefined) {
    patchArgs.push(...githubBodyMediaHeaders(args.updates.body))
    payload.body = args.updates.body
    fieldCount++
  }
  if (args.updates.state !== undefined) {
    payload.state = args.updates.state
    fieldCount++
  }
  if (fieldCount === 0) {
    return { ok: true }
  }
  patchArgs.push('-H', 'Content-Type: application/json; charset=utf-8', '--input', '-')
  const result = await runRest<{ body?: string; body_html?: string }>(
    patchArgs,
    undefined,
    'core',
    {
      ...projectGhExecOptions(args.host),
      stdin: JSON.stringify(payload)
    }
  )
  return result.ok
    ? {
        ok: true,
        bodyImageUrls:
          args.updates.body !== undefined
            ? await githubBodyImageUrls(
                result.data?.body ?? args.updates.body,
                result.data?.body_html
              )
            : undefined
      }
    : { ok: false, error: result.error }
}
