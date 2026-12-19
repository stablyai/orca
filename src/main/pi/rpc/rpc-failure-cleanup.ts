import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { JsonlRpcAgentConnection } from '../../jsonl-rpc/agent-connection'
import { PI_RPC_PEER_OPTIONS } from './prompts/rpc-prompt'
import type { PiRelayedProcess } from './relay/pi-relay-launch'
import type { PiRpcResolvedLaunch } from './launch/rpc-launch-resolution'
import type { PiRpcConnection, PiRpcSessionDeps, PiRpcTurnDeps } from './rpc-session-contracts'
import { PiBackgroundCompactionController } from './compaction/rpc-background-compaction'
import type { StructuredAgentSessionLifecycleEvent } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionLogger } from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { piExitFailure, piExitOutcomeLost } from './rpc-exit-classification'
import type { PiRpcSession } from './rpc-session'

export function closeFailedPiSession(
  session: Pick<PiRpcSession, 'close' | 'input'>,
  logger: StructuredAgentSessionLogger
): void {
  void session
    .close(false)
    .then((result) => {
      if (result.root !== 'exited' && !result.killDelivered) {
        logger.warn('Pi process exit is unverifiable', {
          scope: 'pi-stop',
          sessionId: session.input.identity.sessionId
        })
      }
    })
    .catch((cause: unknown) =>
      logger.error('Pi process cleanup failed', {
        scope: 'pi-stop',
        sessionId: session.input.identity.sessionId,
        error: cause
      })
    )
}

export async function drainPiExitTimeline(input: {
  drained: () => Promise<void>
  unbindReadingControl?: () => void
  logger: StructuredAgentSessionLogger
  sessionId: string
}): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined
  await Promise.race([
    input.drained(),
    new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        input.logger.warn('Pi final timeline did not drain before exit publication', {
          scope: 'pi-exit-drain',
          sessionId: input.sessionId
        })
        resolve()
      }, 2_000)
      timer.unref()
    })
  ]).finally(() => {
    clearTimeout(timer)
    // Final transfer must not treat an already received backlog as startup work.
    input.unbindReadingControl?.()
  })
}

export function piSessionEndedEvent(
  session: Pick<
    PiRpcSession,
    'endedBeforeAcquire' | 'connection' | 'input' | 'generation' | 'requestedClose'
  >,
  error: Error,
  cause: Error,
  observedAt: number
): Extract<StructuredAgentSessionLifecycleEvent, { type: 'ended' }> {
  return {
    type: 'ended',
    ...(session.endedBeforeAcquire ? { endedBeforeAcquire: true as const } : {}),
    ...(session.connection.lastCloseResult?.killDelivered &&
    session.connection.rootVerdict !== 'exited'
      ? { deathEvidenceKind: 'kill-delivered' as const }
      : {}),
    ...(piExitOutcomeLost(session.connection, error, cause) ? { outcomeLost: true as const } : {}),
    sessionId: session.input.identity.sessionId,
    fence: session.input.fence,
    acquisitionGeneration: session.generation,
    observedAt,
    cause: session.requestedClose ? 'requested-close' : 'unexpected-exit',
    reason: cause.message,
    failure: piExitFailure(error, cause)
  }
}

export function createPiSessionBackgroundCompaction(
  session: {
    input: { identity: { sessionId: string } }
    requestedClose: boolean
    failure?: Error
    connection: { closed: boolean }
    turns: { compaction: { running: boolean } }
    relayed?: { reattached: boolean; freshOwed?: boolean }
  },
  launch: PiRpcResolvedLaunch,
  probeDirectory: string | null,
  deps: PiRpcSessionDeps,
  isCurrentSession: () => boolean
): PiBackgroundCompactionController {
  return new PiBackgroundCompactionController({
    launch,
    probeDirectory,
    reattached: session.relayed?.reattached === true,
    reattachedWithoutHook:
      session.relayed?.reattached === true && session.relayed.freshOwed === true,
    backgroundCompaction: deps.backgroundCompaction,
    copyUnsupportedModels: deps.copyUnsupportedModels ?? new Set<string>(),
    logger: deps.logger,
    sessionId: session.input.identity.sessionId,
    isSessionLive: () =>
      !session.requestedClose &&
      !session.failure &&
      !session.connection.closed &&
      isCurrentSession(),
    isCompacting: () => session.turns.compaction.running
  })
}

export function piBackgroundCompactionTurnHooks(
  c: PiBackgroundCompactionController
): Pick<
  PiRpcTurnDeps,
  | 'onModelInForce'
  | 'onStateObserved'
  | 'onUsageObserved'
  | 'onCompactionStart'
  | 'onCompactionEnd'
  | 'onInterrupt'
> {
  return {
    onModelInForce: (model) => c.setModel(model),
    onStateObserved: (state) => c.observeState(state),
    onUsageObserved: (used, turnId) => c.observeUsage(used, turnId),
    onCompactionStart: () => c.onCompactionStart(),
    onCompactionEnd: () => c.onCompactionEnd(),
    onInterrupt: () => c.onInterrupt()
  }
}

export function openPiSessionConnection(
  session: Pick<PiRpcSession, 'input' | 'dialogs' | 'turns' | 'fail'>,
  launch: ProviderProcessLaunch,
  relayed: PiRelayedProcess | undefined,
  deps: PiRpcSessionDeps,
  onExit: (error: Error) => void
): PiRpcConnection {
  return (
    deps.openConnection ??
    ((spec, handlers) => new JsonlRpcAgentConnection(relayed?.managed ?? spec, handlers))
  )(launch, {
    peer: PI_RPC_PEER_OPTIONS,
    onRecord: (frame) =>
      frame.type === 'extension_ui_request'
        ? session.dialogs.receive(frame)
        : session.turns.receive(frame),
    onOversizedEvent: (type, prefix) => session.turns.skipped(type, prefix),
    onClose: (error) => session.fail(error),
    onDiagnostic: (message) =>
      deps.logger.warn(message, { scope: 'pi-rpc', sessionId: session.input.identity.sessionId }),
    onExit
  })
}
