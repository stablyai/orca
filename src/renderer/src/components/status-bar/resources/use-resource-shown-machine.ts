import { useMemo } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { appStoreActions } from '@/store/actions'
import { useRuntimeHostResources } from '../host-connections/use-runtime-host-resources'
import {
  useLocalMachineLabel,
  useUsageMachine,
  type UsageMachineView
} from '../usage/use-usage-host-options'

const POLL_MS = 2_000

/** The machine the Resource Manager shows (the Usage popover's choice) and, for a server, its sample. */
export function useResourceShownMachine(resourceViewActive: boolean) {
  const usageMachine = useUsageMachine()
  const shownHost = parseExecutionHostId(usageMachine.shownHostId)
  // SSH workspaces run through this computer's relay, so they show this computer.
  const serverEnvironmentId = shownHost?.kind === 'runtime' ? shownHost.environmentId : null
  const localLabel = useLocalMachineLabel(usageMachine.hasOtherMachines)
  const machine = useMemo<UsageMachineView>(
    () =>
      serverEnvironmentId || usageMachine.shownHostId === LOCAL_EXECUTION_HOST_ID
        ? usageMachine
        : { ...usageMachine, shownHostId: LOCAL_EXECUTION_HOST_ID, shownLabel: localLabel },
    [usageMachine, serverEnvironmentId, localLabel]
  )
  // Only the shown server is polled; this computer's figures come from its own snapshot.
  const server = useRuntimeHostResources(resourceViewActive, serverEnvironmentId, POLL_MS)
  return {
    machine,
    localLabel,
    serverEnvironmentId,
    serverHostId: serverEnvironmentId ? toRuntimeExecutionHostId(serverEnvironmentId) : null,
    serverSnapshot: server.result?.status === 'sampled' ? server.result.snapshot : null,
    serverProblem:
      server.result && server.result.status !== 'sampled' ? server.result.status : null,
    refreshServer: server.refresh,
    showLocalMachine: () => appStoreActions.setUsageMachine(LOCAL_EXECUTION_HOST_ID)
  }
}
