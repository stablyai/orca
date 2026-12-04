import {
  isUnresolvedOwnerHostId,
  parseExecutionHostId
} from '../../../../../shared/execution-host/execution-host'

/** Hosts whose models New workspace can list and whose create takes the picks: this computer and
 *  paired Orca servers. SSH has no model listing route yet. */
export function newWorkspaceAgentSetupHost(executionHostId: string | undefined): boolean {
  const host = parseExecutionHostId(executionHostId)
  return (
    host?.kind === 'local' ||
    (host?.kind === 'runtime' && !isUnresolvedOwnerHostId(executionHostId))
  )
}
