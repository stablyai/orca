import type { VibeForkMapping } from '../../native-chat/agent-session-journal/forks/vibe-fork-mapping'
import type { AcpAgentConnection, AcpAgentConnectionOptions } from './acp-agent-connection'
import type { AcpKeptSession } from './acp-kept-session'
import type { PromptResponse } from '../generated/acp-protocol.generated'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'

export type KeptAcpAdoptedPrompt = {
  /** Every line the agent sent for this prompt is in the replay. */
  whole?: boolean
  answered: (
    received?: (response: PromptResponse) => void,
    rejected?: (error: unknown) => void
  ) => Promise<PromptResponse>
}

export type AcpKeptSessionLike = Pick<
  AcpKeptSession,
  | 'initialize'
  | 'answerStart'
  | 'agentExited'
  | 'freshOwed'
  | 'replaySettled'
  | 'launchOutgrown'
  | 'owesPrompt'
  | 'replayKey'
  | 'promptReplayedWhole'
  | 'earlierPrompt'
  | 'openWork'
  | 'openWorkUntracked'
  | 'releaseOutput'
> & {
  earlierPrompts?: (count?: number) => readonly KeptAcpAdoptedPrompt[]
  expectsEarlierOutput?: boolean
}

export type AcpStructuredConnection = Pick<
  AcpAgentConnection,
  | 'initialize'
  | 'authenticate'
  | 'requestSessionFreeExtension'
  | 'forkSession'
  | 'listSessions'
  | 'start'
  | 'prompt'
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
  /** Why the current operation can only be stopped by ending the session. */
  readonly turnCancelRefusal?: string
  forkWithMapping?(
    sessionId: string,
    cwd: string,
    throughTurnId?: string,
    signal?: AbortSignal
  ): Promise<{
    sessionId: string
    mapping: VibeForkMapping
  }>
  setMode?: AcpAgentConnection['setMode']
  sideCommand?: AcpAgentConnection['sideCommand']
  steerSession?: AcpAgentConnection['steerSession']
  probeSteerSession?: AcpAgentConnection['probeSteerSession']
  stderrTailAfterExit?: AcpAgentConnection['stderrTailAfterExit']
  readonly lastCloseResult?: AcpAgentConnection['lastCloseResult']
  readonly lostBeforeExit?: AcpAgentConnection['lostBeforeExit']
  readonly kept?: AcpKeptSessionLike | null
  /** Relay id for a relayed shared-server lease, so request/message identity survives restarts. */
  readonly relayId?: string
  readonly onAgentTurnEnded?: () => void
  /** Multiplexed onto a shared ACP server process; single-chat recovery must never signal its PID. */
  readonly shared?: true
  /** True when the shared server is still open and serving live sibling leases (not a failed solo stop). */
  readonly sharedHasLiveSiblings?: boolean
  /** True once the underlying shared server has been drained by login invalidation and should move at idle or next send. */
  readonly sharedServerLoginInvalidated?: boolean
  /** True once the underlying shared server was drained by an auth-config change (`scope === 'auth'`). */
  readonly sharedServerAuthRetired?: boolean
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
