/** Gives a WSL host the settings of the projects moved to it: the move's manifest carries repos, not projects. */
import { z } from 'zod'
import type { Project } from '#shared/project/project-types'
import type { RuntimeRpcResponse } from '#shared/remote-runtime/rpc/runtime-rpc-envelope'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { WSL_MOVE_CUTOVER_PHASES, wslMoveCutoverScope } from '#shared/wsl-move/wsl-move-cutover'
import { scanWslMoveCutovers } from '../cutover-recovery/wsl-move-cutover-journal'

const COMMITTED_FROM = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')

const HostProjectsSchema = lazyZodSchema(() =>
  z.object({
    projects: z.array(
      z.object({
        id: z.string(),
        sourceRepoIds: z.array(z.string()),
        config: z.unknown().optional()
      })
    )
  })
)

type HostProjectCall = (
  method: 'project.list' | 'project.update',
  params: unknown
) => Promise<RuntimeRpcResponse<unknown>>

/** Hosts holding a project this desktop moved to them. */
export function wslMoveCommittedHosts(userDataPath: string): Set<string> {
  return new Set(committedCutovers(userDataPath).map((move) => move.destinationEnvironmentId))
}

function committedCutovers(userDataPath: string) {
  return scanWslMoveCutovers(userDataPath).filter(
    ({ phase }) => WSL_MOVE_CUTOVER_PHASES.indexOf(phase) >= COMMITTED_FROM
  )
}

/** Fills only host rows without any config: every save there writes one, so a later edit always wins. */
export async function copyMovedProjectConfigToWslHost(
  userDataPath: string,
  environmentId: string,
  projects: readonly Project[],
  call: HostProjectCall
): Promise<void> {
  const owed = committedCutovers(userDataPath)
    .filter((move) => move.destinationEnvironmentId === environmentId)
    .flatMap((move) =>
      wslMoveCutoverScope(move).repoIds.flatMap((repoId) => {
        // Settings marks every secret required, and the host would refuse chats until it has a value.
        const { secretDeclarations: _, ...config } =
          projects.find((row) => row.sourceRepoIds.includes(repoId))?.config ?? {}
        return Object.keys(config).length > 0 ? [{ repoId, config }] : []
      })
    )
  if (owed.length === 0) {
    return
  }
  const listed = await call('project.list', {})
  if (!listed.ok) {
    throw new Error(`wsl_move_project_list_refused:${listed.error.code}`)
  }
  const hostProjects = HostProjectsSchema.parse(listed.result).projects
  const given = new Set<string>()
  for (const { repoId, config } of owed) {
    const row = hostProjects.find(({ sourceRepoIds }) => sourceRepoIds.includes(repoId))
    if (row && row.config === undefined && !given.has(row.id)) {
      given.add(row.id)
      const updated = await call('project.update', { projectId: row.id, updates: { config } })
      if (!updated.ok) {
        // The code only: a host's message could repeat a value.
        console.warn('[wsl-move] The host refused project settings:', updated.error.code)
      }
    }
  }
}
