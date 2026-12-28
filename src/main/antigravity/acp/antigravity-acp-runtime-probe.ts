// Initialize agy from a disposable folder, to ask what it can serve without starting a chat.

import { agyDiscoveryFolder, agyDiscoveryHomeArgs } from './agy-discovery-home'
import {
  applyAntigravitySlotUnifiedLoginToEnv,
  type AntigravityCredentialSlot
} from '../credentials/native-credential-slot'
import {
  createAcpAgentConnection,
  type AcpAgentConnection
} from '../../acp/process/acp-agent-connection'
import { ORCA_ACP_CLIENT_INFO } from '../../acp/launch/acp-client-info'
import type { InitializeResponse } from '../../acp/generated/acp-protocol.generated'
import { runAgentModelCatalogSession } from '../../native-chat/agent-model-catalog/agent-model-catalog-probe-runner'
import { waitForProviderExitUntil } from '../../provider-process/provider-process-exit-deadline'
import { resolveProviderChildEnv } from '../../provider-process/provider-process-launch'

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
    const childEnv = resolveProviderChildEnv(launch, process.env)
    let slot: AntigravityCredentialSlot | undefined
    const args = [
      ...launch.args,
      ...(await agyDiscoveryHomeArgs(folder.path, home.sourceHome, {
        includeUserGatewayConfig: home.includeUserGatewayConfig,
        env: childEnv,
        onSlot: (resolvedSlot) => {
          slot = resolvedSlot
        }
      }))
    ]
    const probeEnv = { ...launch.env }
    applyAntigravitySlotUnifiedLoginToEnv(probeEnv, childEnv, slot)
    const probeAbort = new AbortController()
    const launchedAtMs = Date.now()
    outcome.initialized = await runAgentModelCatalogSession(
      () => {
        connection = createAcpAgentConnection(
          { ...launch, env: probeEnv, args, cwd: folder.path },
          { clientInfo: ORCA_ACP_CLIENT_INFO }
        )
        return connection
      },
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
      { label: 'Antigravity', timeoutMs }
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
