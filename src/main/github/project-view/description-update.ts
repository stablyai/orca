import { runRest } from './project-rest'
import { projectGhExecOptions } from './project-host-execution'
import { mergeDescriptionEdit } from '../work-items/description-merge'
import { codeHostFailureText } from '../../../shared/source-control/code-host-failure-copy'
import type { GitHubProjectMutationResult } from '../../../shared/github/projects/project-result-types'

/** The body to write for an edit, with what others wrote since it started. */
export async function resolveDescriptionUpdate(
  resource: string,
  host: string | undefined,
  { body, baseBody }: { body?: string; baseBody?: string }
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
    return read
  }
  const currentBody = read.data.body ?? ''
  const merged = await mergeDescriptionEdit(baseBody, body, currentBody)
  if (merged === null) {
    const message = codeHostFailureText('github.descriptionConflict')
    return { ok: false, error: { type: 'validation_error', message }, currentBody }
  }
  return { ok: true, body: merged }
}
