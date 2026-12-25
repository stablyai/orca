import { runRest } from './project-rest'
import { projectGhExecOptions } from './project-host-execution'
import { mergeDescriptionEdit } from '../work-items/description-merge'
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
  return { ok: true, body: await mergeDescriptionEdit(baseBody, body, read.data.body ?? '') }
}
