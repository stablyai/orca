import type { AgentSessionProcessIdentity } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { providerSpawnedProcessIdentity } from '../../provider-process/provider-spawned-process-identity'
import type {
  StructuredAgentSessionAcquireInput,
  StructuredAgentSessionAdapter
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { AgentSessionStartEndings } from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import type { StructuredAgentSessionProviderOpenInput } from '../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import { JsonlRpcAgentExitError } from '../../jsonl-rpc/agent-connection'
import { withProviderSpawnAbsence } from '../../provider-process/provider-executable-missing'
import type { PiRpcSession } from './rpc-session'
import { piStartFailure } from './rpc-startup-outcome'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  AgentSessionPreSpawnError,
  launchPreparationFailure
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { PiRpcSessionAdapterDeps } from './rpc-session-adapter'
import { buildPiRpcLaunch } from './launch/rpc-launch'

export async function resolvePiStartLaunch(
  deps: Pick<PiRpcSessionAdapterDeps, 'resolveLaunch'>,
  { identity, spawnToken }: StructuredAgentSessionAcquireInput,
  signal: AbortSignal
) {
  let launch: Awaited<ReturnType<PiRpcSessionAdapterDeps['resolveLaunch']>>
  const resolving = deps.resolveLaunch({ identity, spawnToken })
  try {
    launch = await waitForPromiseWithSignal(resolving, signal)
  } catch (error) {
    // A launch that resolves after its start was withdrawn holds nothing: only a start writes its handoff.
    void resolving.catch(() => {})
    // A start withdrawn while resolving is a close, not a failed preparation.
    throw signal.aborted ? new AgentSessionPreSpawnError(error) : launchPreparationFailure(error)
  }
  return { launch, spec: buildPiRpcLaunch(launch), fresh: !launch.sessionFile && !launch.forkFile }
}

/** Takes this child's own exit when first seen, so a start settling meanwhile cannot miss it; the
 *  verdict weighs a failure before it against that exit. */
export function watchPiStartExit(
  session: PiRpcSession,
  input: Pick<StructuredAgentSessionAcquireInput, 'events'>,
  endings: AgentSessionStartEndings
): void {
  const sessionId = session.input.identity.sessionId
  endings.admit(sessionId, session.generation)
  session.connection.onExit((requested) => {
    void session.resolvedLaunch.release?.().catch(() => {})
    if (!requested) {
      input.events?.observeRootExit?.()
      const exited = withProviderSpawnAbsence(
        new JsonlRpcAgentExitError('Pi exited while starting'),
        session.connection.spawnAbsence
      )
      endings.record(sessionId, session.generation, piStartFailure([session.failure, exited]))
    }
  })
}

/** A start's open answers with Pi's verdict; a child that already ended answers with how it
 *  ended, and an answer its own exit followed is still worded as that exit. */
export async function openPiStart(
  sessions: Map<string, PiRpcSession>,
  endings: AgentSessionStartEndings,
  input: StructuredAgentSessionProviderOpenInput
): ReturnType<NonNullable<StructuredAgentSessionAdapter['open']>> {
  const current = sessions.get(input.sessionId)
  // Only this start's own session is opened, or lets go of what it holds.
  const session =
    current?.input.fence === input.fence && current.generation === input.acquisitionGeneration
      ? current
      : undefined
  try {
    if (!session) {
      throw (
        endings.get(input.sessionId, input.acquisitionGeneration) ??
        new Error('Pi child changed before it opened')
      )
    }
    if (session.connection.closed) {
      throw (
        endings.get(input.sessionId, input.acquisitionGeneration) ??
        session.failure ??
        new Error('Pi child ended before it opened')
      )
    }
    return await session.open(input.signal)
  } catch (error) {
    throw piStartFailure(
      error,
      session?.connection.rootVerdict === 'exited' && !session.requestedClose
    )
  } finally {
    // Opened or not, the start is over: Pi read its bot tools handoff at load, or never will.
    await session?.resolvedLaunch.release?.().catch(() => {})
  }
}

/** Wait for the actual CLI before publishing its pre-handshake recovery identity. */
export async function capturePiProcessIdentity(
  session: PiRpcSession,
  input: StructuredAgentSessionAcquireInput,
  readStartTime?: (pid: number) => Promise<number | null>
): Promise<AgentSessionProcessIdentity> {
  await session.connection.spawned
  const spawned = providerSpawnedProcessIdentity(input, 'Pi RPC', readStartTime)
  const pid = session.connection.pid
  if (pid !== undefined) {
    await spawned.onSpawned(pid)
  }
  return spawned.read(pid)
}

export async function awaitPiStoppedRequestEnd(
  session: PiRpcSession | undefined,
  id: string,
  at: number,
  logger: PiRpcSessionAdapterDeps['logger']
): Promise<void> {
  const turn = session?.lane.openTurnId
  if (!session) {
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    if (turn) {
      await Promise.race([
        session.lane.whenTurnLeaves(turn),
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, Math.max(0, at + 2_000 - Date.now()))
          timer.unref()
        })
      ])
    }
  } finally {
    clearTimeout(timer)
  }
  try {
    await session.connection.request('get_state', {}, { timeoutMs: 1_000 })
  } catch (error) {
    logger.warn('Pi checkpoint could not be read before stopping', {
      scope: 'pi-stop-checkpoint',
      sessionId: id,
      error
    })
  }
}
