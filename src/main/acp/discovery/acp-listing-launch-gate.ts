import { acpSpawnWindowKey, type AcpLaunchGate } from '../launch/acp-launch-gate'
import type { ProviderAcquisitionConnection } from '../../provider-process/provider-acquisition-starts'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { AgentModelCatalogListingStoppedError } from '../../native-chat/agent-model-catalog/agent-model-catalog-failures'

/** Sign-in, account-type changes and runtime removal stop a listing's server before they change
 *  its home, and refuse new listings while they run. A listing also takes the account's startup
 *  window until its disposable session opens (or its process closes). */
export async function enterAcpListingGate(
  gate: AcpLaunchGate | undefined,
  signal: AbortSignal | undefined,
  accountHome: AgentSessionAccountHome
) {
  let entered: ReturnType<AcpLaunchGate['enter']> | undefined
  try {
    entered = gate?.enter(signal)
  } catch (error) {
    // Neither a refusal nor a stop says anything about the account, so the catalog must not cache them.
    throw new AgentModelCatalogListingStoppedError(String(error))
  }
  let releaseSpawnWindow: (() => void) | undefined
  try {
    releaseSpawnWindow = await gate?.enterSpawnWindow(
      acpSpawnWindowKey(accountHome),
      entered?.signal ?? signal
    )
  } catch (error) {
    entered?.leave()
    throw new AgentModelCatalogListingStoppedError(String(error))
  }
  const sessionStarted = (): void => {
    const release = releaseSpawnWindow
    releaseSpawnWindow = undefined
    release?.()
  }
  let retainedConnection: ProviderAcquisitionConnection | undefined
  const exited = new WeakSet<ProviderAcquisitionConnection>()
  const hasExited = (connection: ProviderAcquisitionConnection): boolean =>
    exited.has(connection) || connection.lastCloseResult?.root === 'exited'
  return {
    signal: entered?.signal ?? signal,
    retain: <C extends ProviderAcquisitionConnection>(connection: C): C => {
      retainedConnection = connection
      gate?.retain(connection)
      connection.onExit(() => {
        exited.add(connection)
        sessionStarted()
      })
      return connection
    },
    hasExited,
    stopped: (error: unknown): unknown =>
      entered?.signal.aborted && !signal?.aborted
        ? new AgentModelCatalogListingStoppedError(String(error))
        : error,
    sessionStarted,
    onSession: (started: string[]) => (sessionId: string) => {
      started.push(sessionId)
      sessionStarted()
    },
    leave: () => {
      if (!retainedConnection || hasExited(retainedConnection)) {
        sessionStarted()
      }
      entered?.leave()
    }
  }
}
