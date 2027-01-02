import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { relayedPlacementRootExited } from '#shared/agent-session/lifecycle/agent-session-run-placement'
import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { codexPooledRunFromRecord } from '../../../codex/app-server/shared-servers/codex-shared-server-kept-runs'
import {
  keptProviderRelay,
  providerRelayRouteInstalled,
  stopListedDedicatedProviderRelay
} from '../../../provider-relay/app-provider-relays'
import { providerRelayMayKeep } from '../../../provider-relay/provider-relay-launch-inventory'
import { currentPlacement } from '../../../provider-relay/provider-relay-placed-records'
import {
  providerRelayRunGate,
  providerRelayRunLiveness
} from '../../../provider-relay/provider-relay-run-liveness'
import { settleGoneStructuredAgentSessionGeneration } from '../host/structured-agent-session-conversation-open'
import { StructuredAgentSessionEvictionError } from './structured-agent-session-eviction'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'

/** Relayed runs already proven gone in this app, keyed by chat id to `instance:relayId:workload:fence`. */
const settledKeptRuns = new Map<string, string>()

export function keptRelayedRun(record: AgentSessionRecord | null | undefined) {
  const placement = record && currentPlacement(record)
  return placement?.kind === 'relayed'
    ? {
        placement,
        instance: placement.daemon.instance,
        id: `${placement.daemon.instance}:${placement.relayId}:${placement.workload ?? ''}:${placement.launchFence ?? placement.fence}`
      }
    : null
}

export function codexRootThreadIds(record: AgentSessionRecord): string[] {
  return [
    ...new Set(
      record.providerHandleChain.map((link) => link.handle.nativeId).filter((id) => id.length > 0)
    )
  ]
}

/** The terminal host still runs an agent for the chat that this app has not reattached. */
export function keptAgentStillRuns(sessionId: string): boolean {
  return keptProviderRelay(sessionId)?.info.exit === null
}

/** True when the chat may still have an unattached relayed agent on its daemon. */
export function keptAgentMayStillRun(record: AgentSessionRecord | null): boolean {
  if (!record) {
    return false
  }
  const listed = keptProviderRelay(record.sessionId)
  if (listed) {
    return listed.info.exit === null
  }
  const local = record.location.executionHostId === LOCAL_EXECUTION_HOST_ID
  if (!providerRelayRouteInstalled() || !providerRelayMayKeep(record.provider, local)) {
    return false
  }
  const run = keptRelayedRun(record)
  return (
    run !== null &&
    !relayedPlacementRootExited(record, run.placement) &&
    settledKeptRuns.get(record.sessionId) !== run.id
  )
}

/** Ends that agent through the terminal host, which reads no chat folder; false when unproven. */
export async function stopKeptAgent(
  record: AgentSessionRecord,
  shouldStop?: () => boolean
): Promise<boolean> {
  if (shouldStop && !shouldStop()) {
    return false
  }
  const { sessionId } = record
  const run = record.provider === 'codex' ? codexPooledRunFromRecord(record) : null
  if (!run) {
    return stopListedDedicatedProviderRelay(sessionId, shouldStop)
  }
  // Other chats ride the shared server: only this chat's threads stop.
  const pool = await import('../../../codex/app-server/shared-servers/codex-shared-server-pool')
  if (shouldStop && !shouldStop()) {
    return false
  }
  return pool
    .sharedCodexServerPool()
    .stopKeptChat({ sessionId, run, rootThreadIds: codexRootThreadIds(record), shouldStop })
}

/** The same for a Stop or close, which an older terminal host can only answer by listing it ended. */
async function endKeptAgent(
  record: AgentSessionRecord,
  shouldStop?: () => boolean
): Promise<boolean> {
  const wasListed = keptProviderRelay(record.sessionId) !== undefined
  if (await stopKeptAgent(record, shouldStop)) {
    return true
  }
  if (shouldStop && !shouldStop()) {
    return false
  }
  const live = await providerRelayRunLiveness(record, { fresh: true })
  return (
    live === 'gone' ||
    (!wasListed &&
      live === 'kept' &&
      (!shouldStop || shouldStop()) &&
      (await stopKeptAgent(record, shouldStop)))
  )
}

type KeptAgentContext = Pick<StructuredAgentSessionMutationContext, 'deps' | 'sessions'>

/** Ends a kept agent for a Stop or close and settles its turn: no child exists to report the end.
 *  Returns false when `shouldStop` cancelled it, which a close already sent may not have heeded. */
export async function stopKeptAgentTurn(
  context: KeptAgentContext,
  sessionId: string,
  shouldStop?: () => boolean
): Promise<boolean> {
  const record = context.deps.store.getRecord(sessionId)
  if (!record || !(await endKeptAgent(record, shouldStop))) {
    if (shouldStop && !shouldStop()) {
      return false
    }
    throw new StructuredAgentSessionEvictionError(
      'stop-provider-child',
      sessionId,
      new Error('kept agent exit was not proven')
    )
  }
  await settleEndedKeptAgentTurn(context, sessionId)
  return true
}

/** Settles a kept agent's turn if it has ended, without ending it; false while that is unproven. */
export async function settleKeptAgentTurnIfEnded(
  context: KeptAgentContext,
  sessionId: string
): Promise<boolean> {
  const record = context.deps.store.getRecord(sessionId)
  if (record && (await providerRelayRunLiveness(record, { fresh: true })) !== 'gone') {
    return false
  }
  await settleEndedKeptAgentTurn(context, sessionId)
  return true
}

export async function settleEndedKeptAgentTurn(
  { deps, sessions }: KeptAgentContext,
  sessionId: string
): Promise<void> {
  const run = keptRelayedRun(deps.store.getRecord(sessionId))
  await providerRelayRunGate(sessionId, 'gone')
  if (run) {
    settledKeptRuns.set(sessionId, run.id)
  }
  const session = sessions.get(sessionId)
  if (session && !session.child) {
    await settleGoneStructuredAgentSessionGeneration(deps, sessionId, session)
  }
}
