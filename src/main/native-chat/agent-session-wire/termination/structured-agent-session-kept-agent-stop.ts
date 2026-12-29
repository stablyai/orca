import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { codexPooledRunFromRecord } from '../../../codex/app-server/shared-servers/codex-shared-server-kept-runs'
import {
  keptProviderRelay,
  stopListedDedicatedProviderRelay
} from '../../../provider-relay/app-provider-relays'
import {
  providerRelayRunGate,
  providerRelayRunLiveness
} from '../../../provider-relay/provider-relay-run-liveness'
import { settleGoneStructuredAgentSessionGeneration } from '../host/structured-agent-session-conversation-open'
import { StructuredAgentSessionEvictionError } from './structured-agent-session-eviction'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'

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

/** Ends that agent through the terminal host, which reads no chat folder; false when unproven. */
export async function stopKeptAgent(record: AgentSessionRecord): Promise<boolean> {
  const { sessionId } = record
  const run = record.provider === 'codex' ? codexPooledRunFromRecord(record) : null
  if (!run) {
    return stopListedDedicatedProviderRelay(sessionId)
  }
  // Other chats ride the shared server: only this chat's threads stop.
  const pool = await import('../../../codex/app-server/shared-servers/codex-shared-server-pool')
  return pool
    .sharedCodexServerPool()
    .stopKeptChat({ sessionId, run, rootThreadIds: codexRootThreadIds(record) })
}

/** The same for a Stop or close, which an older terminal host can only answer by listing it ended. */
async function endKeptAgent(record: AgentSessionRecord): Promise<boolean> {
  return (
    (await stopKeptAgent(record)) ||
    (await providerRelayRunLiveness(record, { fresh: true })) === 'gone'
  )
}

/** Ends a kept agent for a Stop or close and settles its turn: no child exists to report the end. */
export async function stopKeptAgentTurn(
  { deps, sessions }: Pick<StructuredAgentSessionMutationContext, 'deps' | 'sessions'>,
  sessionId: string
): Promise<void> {
  const record = deps.store.getRecord(sessionId)
  if (!record || !(await endKeptAgent(record))) {
    throw new StructuredAgentSessionEvictionError(
      'stop-provider-child',
      sessionId,
      new Error('kept agent exit was not proven')
    )
  }
  await providerRelayRunGate(sessionId, 'gone')
  const session = sessions.get(sessionId)
  if (session && !session.child) {
    await settleGoneStructuredAgentSessionGeneration(deps, sessionId, session)
  }
}
