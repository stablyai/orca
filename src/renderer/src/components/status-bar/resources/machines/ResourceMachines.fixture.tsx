import { defineFixture } from '../../../../component-fixtures/component-fixture'
import type { AppState } from '../../../../store/types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { ResourceMachines } from './ResourceMachines'

const GiB = 1024 ** 3

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture machines need only id and name for labels.
const MACHINES = [
  { id: 'env-build-server', name: 'build-server' },
  { id: 'env-gpu-runner', name: 'gpu-runner-with-a-long-machine-name' }
] as unknown as AppState['runtimeEnvironments']

function machinesFixture(cpuPercent: number, usedGiB: number) {
  return defineFixture({
    width: 416,
    store: {
      runtimeEnvironments: MACHINES,
      settings: { ...getDefaultSettings('/tmp'), machineName: 'studio-laptop' }
    },
    setup: () => {
      let reads = 0
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row reads only the result.
      window.api.runtime.call = (async () => {
        reads++
        return {
          id: 'fixture',
          ok: true,
          result: {
            cpuBusyMs: reads * cpuPercent,
            cpuTotalMs: reads * 100,
            usedMemory: usedGiB * GiB,
            totalMemory: 64 * GiB
          },
          _meta: { runtimeId: 'fixture' }
        }
      }) as unknown as typeof window.api.runtime.call
    },
    render: () => (
      <ResourceMachines
        active
        shownHostId={null}
        followedHostId={toRuntimeExecutionHostId('relayed-wsl')}
        followedLabel="Ubuntu on build-server"
        focusShown={false}
        onOpenMachine={() => {}}
      />
    ),
    interact: () => new Promise((resolve) => setTimeout(resolve, 1_800))
  })
}

export const idle = machinesFixture(18, 34.6)
export const strained = machinesFixture(97, 57)
