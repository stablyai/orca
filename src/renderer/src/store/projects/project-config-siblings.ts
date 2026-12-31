import { parseExecutionHostId, type ExecutionHostId } from '#shared/execution-host/execution-host'
import type { ProjectHostSetup } from '#shared/project/project-types'

export function projectConfigSiblingHostIds(
  setups: readonly ProjectHostSetup[],
  projectId: string,
  primaryHostId: ExecutionHostId
): Set<ExecutionHostId> {
  return new Set(
    setups
      .filter((setup) => {
        if (setup.projectId !== projectId || setup.hostId === primaryHostId) {
          return false
        }
        const kind = parseExecutionHostId(setup.hostId)?.kind
        return kind === 'runtime' || kind === 'local'
      })
      .map((setup) => setup.hostId)
  )
}
