import { useMemo, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { projectlessThreadHostId } from '@/components/sidebar/threads/projectless-thread-host'
import type { ComposerAgentRows } from '@/hooks/composer-state/card-projection/composer-agent-rows-target'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { parseRoutableExecutionHostId } from '../../../../shared/execution-host/execution-host'

/** The project chip's "No project": whether this machine has it, and which agents it would start. */
export function useNoProjectChoice({
  enabled,
  inProject,
  startsWorkspace,
  resumed
}: {
  enabled: boolean
  /** The page was opened from a project, or for one. */
  inProject: boolean
  startsWorkspace: boolean
  resumed: boolean | undefined
}) {
  const hostId = useAppStoreFieldsWhen(enabled, workspaceOwnerKeys, projectlessThreadHostId, null)
  const host = hostId && !isWebClientLocation() ? parseRoutableExecutionHostId(hostId) : null
  // SSH machines have no Home to put such a thread in.
  const offered = host !== null && host.kind !== 'ssh'
  const [picked, choose] = useState<boolean | null>(resumed ?? null)
  const selected = offered && (picked ?? (!inProject && !startsWorkspace))
  const environmentId = host?.kind === 'runtime' ? host.environmentId : null
  const agentRows = useMemo<ComposerAgentRows | null>(
    () =>
      selected && hostId
        ? {
            target: {
              workspace: {
                kind: 'folder',
                runtimeEnvironmentId: environmentId,
                executionHostId: hostId
              }
            },
            detectionTarget: environmentId ? { kind: 'runtime', environmentId } : { kind: 'local' }
          }
        : null,
    [environmentId, hostId, selected]
  )
  /** The thread will run on this machine, which can read files attached before it has a folder. */
  const startsHere = selected && host?.kind === 'local'
  return { offered, selected, startsHere, choose, agentRows }
}

export type NoProjectChoice = ReturnType<typeof useNoProjectChoice>
