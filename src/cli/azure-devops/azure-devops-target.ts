import { getOptionalStringFlag } from '../arguments/flags'
import type { HandlerContext } from '../dispatch/dispatch'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveCurrentWorktreeSelection } from '../workspace-selection/workspace-selector'

/** The repo selector every Azure DevOps call is scoped to, after checking the host can serve it. */
export async function resolveAzureDevOpsRepoFlag(
  context: HandlerContext,
  capability: string
): Promise<string> {
  const runtime = await context.client.call('status.get')
  if (!runtime.result.capabilities?.includes(capability)) {
    throw new RuntimeClientError(
      'incompatible_runtime',
      'Update Orca on the execution host to use these Azure DevOps commands.'
    )
  }
  const explicit = getOptionalStringFlag(context.flags, 'repo')?.trim()
  if (explicit) {
    return explicit
  }
  const { worktreeId } = await resolveCurrentWorktreeSelection(context.cwd, context.client)
  // Worktree ids are `<repoId>::<path>`; these commands only need the repo's remote.
  return `id:${worktreeId.slice(0, worktreeId.indexOf('::'))}`
}
