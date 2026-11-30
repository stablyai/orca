import { installFatalSignalListenerGuard } from '../../crash-reporting/fatal-signal-listener-guard'
import { dropE2eSpawnLogOutsideE2e } from '../../startup/testing/e2e-spawn-log-env'
import { clearWindowsStdHandleInheritance } from '../../startup/windows-startup/windows-std-handle-inheritance'
import { installWindowsIsolatedSpawner } from '../../startup/windows-startup/windows-isolated-spawner'
import { ignoreInheritedWslHostsGateState } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-internal-gate'
import { createAgentHookIngestHttpRuntime } from './agent-hook-ingest-http-runtime'
import type { IngestHostMessagePort } from './agent-hook-ingest-host-protocol'

installFatalSignalListenerGuard()
dropE2eSpawnLogOutsideE2e()
clearWindowsStdHandleInheritance()
installWindowsIsolatedSpawner()
ignoreInheritedWslHostsGateState()

const parent:
  | {
      on(
        event: 'message',
        listener: (event: { data: unknown; ports: IngestHostMessagePort[] }) => void
      ): unknown
    }
  | undefined = process.parentPort

if (!parent) {
  throw new Error('Agent hook ingest host must be launched as a utility process.')
}

let attached = false
parent.on('message', (event) => {
  if (attached) {
    return
  }
  const port = event.ports?.[0]
  if (!port) {
    return
  }
  attached = true
  createAgentHookIngestHttpRuntime(port)
})
