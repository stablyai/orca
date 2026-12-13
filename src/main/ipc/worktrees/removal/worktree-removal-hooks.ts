// The removal flow's hook calls, from one module so the flow stays within its line budget.
import { runHook } from '../../../workspace-hooks/hooks'
import { getWorkspacePortBlockForPath } from '../../../workspace-ports/workspace-port-block-registry'

export { getEffectiveHooksAsync } from '../../../workspace-hooks/hooks'

/** runHook, after making sure the workspace's own port block exists (none yet if no terminal opened). */
export async function runRemovalHook(
  ...args: Parameters<typeof runHook>
): Promise<Awaited<ReturnType<typeof runHook>>> {
  await getWorkspacePortBlockForPath(args[1]).catch(() => null)
  return runHook(...args)
}
