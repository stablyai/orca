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
import { PiRpcSession } from './rpc-session'
import { openPiMemoryFlushBridge, withPiMemoryFlushBridge } from './rpc-memory-flush'
import { createHash, randomUUID } from 'node:crypto'
import { dirname } from 'node:path'
import { writePiExtensionFile } from './launch/pi-extension-file'
import * as piRelay from './relay/pi-relay-launch'
import type { PiRpcResolvedLaunch } from './launch/rpc-launch-resolution'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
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
  try {
    launch = await waitForPromiseWithSignal(deps.resolveLaunch({ identity, spawnToken }), signal)
  } catch (error) {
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
  const session = sessions.get(input.sessionId)
  try {
    if (
      !session ||
      session.input.fence !== input.fence ||
      session.generation !== input.acquisitionGeneration
    ) {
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

export async function createPiRpcSession(
  input: StructuredAgentSessionAcquireInput,
  deps: PiRpcSessionAdapterDeps,
  launch: PiRpcResolvedLaunch,
  spec: ProviderProcessLaunch,
  fresh: boolean,
  isCurrent: (session: PiRpcSession) => boolean,
  signal: AbortSignal
): Promise<{
  session: PiRpcSession
  relayed: piRelay.PiRelayedProcess | null
  releaseAdmission?: () => void
}> {
  let session: PiRpcSession | undefined
  const bridge = await openPiMemoryFlushBridge(deps, input, launch, () => {
    if (
      !session ||
      !isCurrent(session) ||
      session.requestedClose ||
      session.failure ||
      session.connection.closed
    ) {
      throw new Error('Pi memory preservation provider changed')
    }
  })
  let relayed: piRelay.PiRelayedProcess | null = null
  let releaseAdmission: (() => void) | undefined
  try {
    const configurationFile =
      bridge && launch.memoryFlushExtension
        ? await writePiExtensionFile(
            dirname(launch.memoryFlushExtension),
            `memory-flush-${createHash('sha256').update(input.identity.sessionId).digest('hex')}.json`,
            bridge.configuration,
            { mode: 0o600 }
          )
        : undefined
    const processLaunch = withPiMemoryFlushBridge(spec, bridge, configurationFile)
    ;({ relayed, releaseAdmission } = await piRelay.preparePiRelayOrAdmit(
      deps,
      input,
      launch,
      processLaunch,
      signal
    ))
    signal.throwIfAborted()
    session = new PiRpcSession(
      input,
      randomUUID(),
      processLaunch,
      deps,
      launch,
      fresh,
      relayed ?? undefined,
      () => session !== undefined && isCurrent(session),
      bridge
    )
    return { session, relayed, releaseAdmission }
  } catch (error) {
    releaseAdmission?.()
    await piRelay.releaseUnusedPiRelay(relayed)
    await bridge?.close()
    throw error
  }
}
