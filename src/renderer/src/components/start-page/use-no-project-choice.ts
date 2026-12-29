import { useMemo, useState } from 'react'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { projectlessThreadHostId } from '@/components/sidebar/threads/projectless-thread-host'
import { useTranslate } from '@/i18n/use-translate'
import type { ComposerAgentRows } from '@/hooks/composer-state/card-projection/composer-agent-rows-target'
import { isMainWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceOwnerKeys } from '@/lib/workspace/ownership/worktree-runtime-owner-state'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { parseRoutableExecutionHostId } from '#shared/execution-host/execution-host'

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
  // SSH machines cannot make such a thread's folder, and a new folder opens in the main window.
  const available = host !== null && host.kind !== 'ssh' && isMainWindow()
  const [picked, choose] = useState<boolean | null>(resumed ?? null)
  // The user's own choice stays where it cannot start, or the task would go to a project instead.
  const selected =
    host !== null &&
    (picked === true || (available && (picked ?? (!inProject && !startsWorkspace))))
  const environmentId = host?.kind === 'runtime' ? host.environmentId : null
  const agentRows = useMemo<ComposerAgentRows | null>(
    () =>
      selected && available && hostId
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
    [available, environmentId, hostId, selected]
  )
  /** The thread will run on this machine, which can read files attached before it has a folder. */
  const startsHere = selected && host?.kind === 'local'
  const t = useTranslate()
  const blockedReason =
    selected && !available
      ? t(
          'threads.host',
          'Threads without a project are unavailable on this host. Start in an open workspace instead.'
        )
      : null
  return {
    offered: available || selected,
    selected,
    blockedReason,
    hostId,
    startsHere,
    choose,
    agentRows
  }
}

export type NoProjectChoice = ReturnType<typeof useNoProjectChoice>
