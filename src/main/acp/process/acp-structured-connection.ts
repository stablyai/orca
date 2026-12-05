import type { AcpAgentConnection, AcpAgentConnectionOptions } from './acp-agent-connection'
import type { AcpKeptSession } from './acp-kept-session'
import type { AcpKeptSessionLike } from '../shared-server/acp-shared-server-kept-lease'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'

export type AcpPromptTracking = {
  clientMessageId: string
  commandTurnId?: string
}

export type AcpStructuredConnection = Pick<
  AcpAgentConnection,
  | 'initialize'
  | 'authenticate'
  | 'requestSessionFreeExtension'
  | 'forkSession'
  | 'listSessions'
  | 'start'
  | 'cancel'
  | 'setConfigOption'
  | 'setModel'
  | 'requestExtension'
  | 'closeSession'
  | 'subscribe'
  | 'closed'
  | 'spawned'
  | 'pid'
  | 'exited'
  | 'spawnAbsence'
  | 'stderrTail'
  | 'exitStatus'
  | 'onExit'
  | 'pauseReading'
  | 'resumeReading'
  | 'close'
  | 'processTreeUnproven'
> & {
  prompt: (
    prompt: Parameters<AcpAgentConnection['prompt']>[0],
    meta?: Parameters<AcpAgentConnection['prompt']>[1],
    received?: Parameters<AcpAgentConnection['prompt']>[2],
    rejected?: Parameters<AcpAgentConnection['prompt']>[3],
    tracking?: AcpPromptTracking
  ) => ReturnType<AcpAgentConnection['prompt']>
  readonly lastCloseResult?: AcpAgentConnection['lastCloseResult']
  readonly lostBeforeExit?: AcpAgentConnection['lostBeforeExit']
  readonly kept?: AcpKeptSessionLike | null
  /** Restored account key of a reattached shared server, when different from the current selection. */
  readonly keptAccountKey?: string
  /** Daemon relay id backing this connection (dedicated or shared), for stable request card ids. */
  readonly relayId?: string
  /** Multiplexed onto a shared ACP server process; single-chat recovery must never signal its PID. */
  readonly shared?: true
  /** True when the shared server is still open and serving live sibling leases (not a failed solo stop). */
  readonly sharedHasLiveSiblings?: boolean
  /** Retires a degraded shared server from the pool when no other lease is active on it. */
  retireSharedServer?: () => void
  /** The earlier app's prompt to a kept agent, when this agent reads its failure differently. */
  earlierPrompt?: (sentAt?: number) => ReturnType<AcpKeptSession['earlierPrompt']>
}

export type ConnectAcpAgent<Connection = AcpStructuredConnection> = (
  launch: ProviderProcessLaunch,
  options: AcpAgentConnectionOptions
) => Connection

/** Waits for process exit, abort or timeout. */
export function waitForAcpExit(
  connection: AcpStructuredConnection,
  ms: number,
  signal: AbortSignal
): Promise<void> {
  if (connection.exited || signal.aborted) {
    return Promise.resolve()
  }
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    signal.addEventListener('abort', done, { once: true })
    connection.onExit(done)
  })
}
