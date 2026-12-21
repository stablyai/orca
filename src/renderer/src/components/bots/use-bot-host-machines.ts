import { useMemo } from 'react'
import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { selectExecutionHostDisplayLabel } from '@/runtime/hosts/display/execution-host-display-label'
import type { BotMachineGroupsView } from '@/lib/bot-machine-groups-client'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { botMachineOfHost, type BotHostMachine } from './bot-sidebar-machines'
import { selectBotStoreInstallationId } from './use-bot-worker-statuses'

/** Each listed host as a machine, also one whose Orca is too old to say which it is. */
export function useBotHostMachines(
  hostIds: readonly ExecutionHostId[],
  reported: BotMachineGroupsView['machines']
): ReadonlyMap<ExecutionHostId, BotHostMachine> {
  // One string, so a status tick that names no host anew re-renders nothing.
  const known = useAppStoreWithHostStatuses((state, statuses) =>
    hostIds
      .map(
        (hostId) =>
          `${selectBotStoreInstallationId(state, statuses, hostId) ?? ''}\t${selectExecutionHostDisplayLabel(state, hostId)}`
      )
      .join('\n')
  )
  return useMemo(() => {
    const facts = known.split('\n')
    return new Map(
      hostIds.map((hostId, index) => {
        const [installationId = '', label = hostId] = facts[index]?.split('\t') ?? []
        return [
          hostId,
          botMachineOfHost(hostId, reported.get(hostId), installationId || undefined, label)
        ]
      })
    )
  }, [hostIds, known, reported])
}
