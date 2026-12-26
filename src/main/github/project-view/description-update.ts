import { runRest } from './project-rest'
import { projectGhExecOptions } from './project-host-execution'
import { DESCRIPTION_NOT_SAVED, mergeDescriptionEdit } from '../work-items/description-merge'
import type { GitHubProjectMutationResult } from '../../../shared/github/projects/project-result-types'
import type { GitHubDescriptionEdit } from '../../../shared/work-items/issue-mutation-types'

/** The body to write for an edit, with what others wrote since it started. */
export async function resolveDescriptionUpdate(
  resource: string,
  host: string | undefined,
  { body, baseBody, unconfirmedBodies }: { body?: string } & GitHubDescriptionEdit
): Promise<
  { ok: true; body: string | undefined } | Extract<GitHubProjectMutationResult, { ok: false }>
> {
  if (body === undefined || baseBody === undefined) {
    return { ok: true, body }
  }
  const read = await runRest<{ body?: string | null }>(
    [resource],
    undefined,
    'core',
    projectGhExecOptions(host)
  )
  if (!read.ok) {
    return { ...read, bodyNotSent: true }
  }
  const edit = { body, baseBody, unconfirmedBodies }
  const merged = await mergeDescriptionEdit(edit, read.data.body ?? '')
  return merged === null
    ? { ok: false, error: { type: 'unknown', message: DESCRIPTION_NOT_SAVED }, bodyNotSent: true }
    : { ok: true, body: merged }
}
