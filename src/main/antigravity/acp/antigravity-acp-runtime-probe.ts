// Initialize agy from a disposable folder, to ask what it can serve without starting a chat.

import { agyDiscoveryFolder, agyDiscoveryHomeArgs } from './agy-discovery-home'
import {
  createAcpAgentConnection,
  type AcpAgentConnection
} from '../../acp/process/acp-agent-connection'
import { ORCA_ACP_CLIENT_INFO } from '../../acp/launch/acp-client-info'
import type { InitializeResponse } from '../../acp/generated/acp-protocol.generated'
import {
  AgentModelCatalogProbeError,
  runAgentModelCatalogSession
} from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { modelCatalogWorkerSpawner } from '../../native-chat/agent-model-catalog/agent-model-catalog-worker-spawn'
import { waitForProviderExitUntil } from '../../provider-process/provider-process-exit-deadline'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'
import { windowsDiscovery } from '../../worker-thread-child-process/windows-discovery'

// A close can return before agy's exit is seen; a check that answered still waits for that proof.
const EXIT_PROOF_WAIT_MS = 5_000

type ProbeLaunch = {
  command: string
  args: string[]
  env: Record<string, string>
  envToDelete: string[]
}

/** What one initialize from a disposable folder settled with. */
type InitializeOutcome = {
  initialized: InitializeResponse | null
  failed: boolean
  failure: unknown
}

type ProbeHome = {
  stateDirectory: string
  sourceHome?: string
  includeUserGatewayConfig?: boolean
}

type InitializeCheck = (
  connection: AcpAgentConnection,
  initialized: InitializeResponse,
  folder: string,
  launchContext?: { args: readonly string[]; launchedAtMs: number; signal?: AbortSignal }
) => Promise<void>

async function initializeFromDisposableFolder(
  launch: ProbeLaunch,
  timeoutMs: number,
  home: ProbeHome,
  check: InitializeCheck
): Promise<InitializeOutcome> {
  const folder = await agyDiscoveryFolder(home.stateDirectory)
  let connection: AcpAgentConnection | undefined
  const outcome: InitializeOutcome = { initialized: null, failed: false, failure: null }
  try {
    const deadline = Date.now() + timeoutMs
    const args = [
      ...launch.args,
      ...(await agyDiscoveryHomeArgs(folder.path, home.sourceHome, {
        includeUserGatewayConfig: home.includeUserGatewayConfig,
        env: resolveProviderChildEnv(launch, process.env)
      }))
    ]
    const beforePrepareMs = deadline - Date.now()
    if (beforePrepareMs <= 0) {
      throw new AgentModelCatalogProbeError('Antigravity listing timed out', 'timeout')
    }
    const spawnImpl = windowsDiscovery
      ? await windowsDiscovery.preparePipedProbe(beforePrepareMs)
      : modelCatalogWorkerSpawner()
    const remainingTimeoutMs = deadline - Date.now()
    if (remainingTimeoutMs <= 0) {
      throw new AgentModelCatalogProbeError('Antigravity listing timed out', 'timeout')
    }
    const probeAbort = new AbortController()
    const launchedAtMs = Date.now()
    const opened = createAcpAgentConnection(
      { ...launch, args, cwd: folder.path },
      { clientInfo: ORCA_ACP_CLIENT_INFO },
      spawnImpl
    )
    connection = opened
    if (spawnImpl) {
      // Slow Windows process creation must not use up the time agy has to answer.
      await opened.spawned
    }
    outcome.initialized = await runAgentModelCatalogSession(
      () => opened,
      async (started, ready) => {
        ready(async () => {
          probeAbort.abort()
        })
        const response = await started.initialize()
        await check(started, response, folder.path, {
          args,
          launchedAtMs,
          signal: probeAbort.signal
        })
        return response
      },
      { label: 'Antigravity', timeoutMs: remainingTimeoutMs }
    )
  } catch (error) {
    outcome.failed = true
    outcome.failure = error
  }
  if (connection && !connection.exited) {
    await waitForProviderExitUntil(connection, EXIT_PROOF_WAIT_MS)
  }
  if (connection && !connection.exited) {
    outcome.failure = new Error(
      'Its exit was not proven after the check',
      outcome.failed ? { cause: outcome.failure } : undefined
    )
    outcome.failed = true
    connection.onExit(() => void folder.remove())
  } else {
    await folder.remove()
  }
  return outcome
}

/** Initializes from a disposable folder, then runs `check` there within the same deadline; rejects
 *  unless agy's exit is proven afterwards. */
export async function initializeAntigravityAcp(
  launch: ProbeLaunch,
  timeoutMs: number,
  home: ProbeHome,
  check: InitializeCheck
): Promise<InitializeResponse> {
  const outcome = await initializeFromDisposableFolder(launch, timeoutMs, home, check)
  if (outcome.failed || !outcome.initialized) {
    throw outcome.failure
  }
  return outcome.initialized
}
