import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { PreambleParams } from './worker-dispatch-preamble'

type PreambleWorkspaceRuntime = Partial<
  Pick<OrcaRuntimeService, 'getOrchestrationWorkspaceSelectorArgument'>
>
type PreambleWorkspaceRow = { id: string; displayName?: string; branch: string; path: string }

/** The YOUR WORKSPACE block's values for a workspace row the caller already holds. */
export function preambleWorkspaceFromRow(
  runtime: PreambleWorkspaceRuntime,
  row: PreambleWorkspaceRow,
  handle = ''
): NonNullable<PreambleParams['workspace']> {
  return {
    id: row.id,
    name: row.displayName || row.branch,
    path: row.path,
    parentArgument: runtime.getOrchestrationWorkspaceSelectorArgument?.(handle, row.id)
  }
}

export async function workerPreambleWorkspace(
  runtime: Pick<OrcaRuntimeService, 'showManagedTerminalWorkspace'> & PreambleWorkspaceRuntime,
  id?: string | null,
  handle = ''
): Promise<PreambleParams['workspace']> {
  if (!id) {
    return undefined
  }
  try {
    return preambleWorkspaceFromRow(
      runtime,
      await runtime.showManagedTerminalWorkspace(`id:${id}`),
      handle
    )
  } catch {
    return undefined
  }
}
