// Orca Cloud's part of orcad activation once readiness is published: the deferred post-ready work,
// and the busy signals the idle exit and the control plane's work verdict both read.
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { orcadSchedulersKeepHostBusy } from './host-runtime/orcad-schedulers'
import { orcadPostReadyDeps, startOrcadPostReadyWork } from './orcad-post-ready-work'
import { installOrcadWorkProbes, startOrcadWorkVerdictBeacon } from './orcad-work-verdict-beacon'
import { isCloudWorkspaceOrcad } from '../runtime/secrets/session-env-names'
import { startCloudMcpServerSync } from '../mcp-servers/cloud/cloud-mcp-server-watch'
import { mcpHostListFolder } from '../mcp-servers/mcp-host-list-folder'

type OrcadWorkProbes = Parameters<typeof installOrcadWorkProbes>[0]

/** Imports after it hold the event loop ~100 ms; let the daemon fork first and boot alongside. */
export async function daemonHeadStart(daemonStartup: Promise<unknown>): Promise<void> {
  const { daemonLaunchHeadStart } = await import('./daemon/orcad-daemon-launch-head-start')
  await daemonLaunchHeadStart(daemonStartup)
}

export function startCloudReadyWork(
  runtime: OrcaRuntimeService,
  store: Parameters<typeof orcadSchedulersKeepHostBusy>[1] &
    Parameters<typeof orcadPostReadyDeps>[1],
  rpc: Parameters<typeof orcadPostReadyDeps>[2],
  agentStates: OrcadWorkProbes['agentStates']
): { probes: OrcadWorkProbes; stop: () => void } {
  void startOrcadPostReadyWork(orcadPostReadyDeps(runtime, store, rpc))
  const probes: OrcadWorkProbes = {
    agentStates,
    automationsBusy: () => orcadSchedulersKeepHostBusy(runtime, store),
    emulatorsBusy: async () =>
      (await runtime.getEmulatorBridge()?.hasLiveManagedSessions()) ?? false
  }
  installOrcadWorkProbes(probes)
  // The run's Orca Cloud MCP servers join this host's list, so its agents get them the usual way.
  const stopCloudMcp = isCloudWorkspaceOrcad()
    ? startCloudMcpServerSync({
        changed: () => {
          runtime.notifyMcpServersChanged()
          void import('../mcp-servers/shared-process/shared-mcp-processes')
            .then(({ sharedMcpProcesses }) => sharedMcpProcesses.reconcile(mcpHostListFolder()))
            .catch(() => {})
        }
      })
    : () => {}
  const stopBeacon = startOrcadWorkVerdictBeacon(() => runtime.terminalRunFacts.readLatestInputAt())
  return {
    probes,
    stop: () => {
      stopCloudMcp()
      stopBeacon()
    }
  }
}
