import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { AgentSessionSubagentAssignmentRead } from '../../../../shared/agent-session/subagents/agent-session-subagent-assignment'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { namedSubagents } from '../../../../shared/native-chat/transcript/subagents/native-chat-subagent-items'
import { codexCollabRowAgentIds } from '../../../../shared/agent-hook-listener/providers/codex/codex-collab-agent-tools'
import { agentSessionProviderHandleChainHead } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { isLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { readIndexedCodexSubagentAssignment } from '../../../codex/history/index/codex-indexed-subagent-assignment'
import { codexNonMessageIdentity } from '../../../codex/structured/items/codex-thread-item-identity'
import { codexJournalItem } from '../../../codex/structured/items/codex-structured-item-translation'
import type {
  StructuredAgentSessionHostDeps,
  StructuredAgentSessionHostSession
} from './structured-agent-session-host-types'

const cachedAssignments = new WeakMap<object, Map<string, Promise<string | null>>>()
const MAX_CACHED_ASSIGNMENTS = 128

/** Only the journal's own naming row authorizes reading a specific provider child. */
export function namedCodexSubagentParent(
  roster: AgentJournalRenderItem | null,
  childId: string,
  rootThreadId: string
): string | null {
  if (
    roster?.body.kind !== 'message' ||
    !roster.body.blocks.flatMap(namedSubagents).some((child) => child.id === childId)
  ) {
    return null
  }
  const parent = roster.agentId ?? rootThreadId
  return parent && parent !== childId ? parent : null
}

export async function readStructuredSubagentAssignment(
  context: {
    deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'sessionMembershipCurrent'>
    conversation: (id: string) => Promise<StructuredAgentSessionHostSession>
    serialize: <T>(id: string, task: () => Promise<T>) => Promise<T>
  },
  request: AgentSessionSubagentAssignmentRead,
  signal: AbortSignal
): Promise<string | null> {
  const { sessionId, agentId, rosterItemId } = request
  const session = await context.conversation(sessionId)
  const { journal } = session
  const record = context.deps.store.getConversation(sessionId)
  const head = record && agentSessionProviderHandleChainHead(record.providerHandleChain)
  const home =
    session.child?.accountHome ?? record?.launchedAccount?.accountHome ?? record?.accountHome
  if (
    !record ||
    record.provider !== 'codex' ||
    head?.handle.transport !== 'codex-app-server' ||
    !home ||
    !isLegacyAgentSessionAccountHome(home) ||
    home.variable !== 'CODEX_HOME' ||
    !home.path ||
    context.deps.sessionMembershipCurrent?.(sessionId) === false
  ) {
    return null
  }
  const roster = await journal.reads.item(rosterItemId)
  const provenance = await journal.reads.itemProvenance(rosterItemId)
  const spawnedUnder = record.providerHandleChain.findLast(
    (link) => link.mintedAtFence <= (provenance.ownerFence ?? record.currentFence)
  )
  const rootThreadId =
    spawnedUnder?.handle.transport === 'codex-app-server'
      ? spawnedUnder.handle.nativeId
      : head.handle.nativeId
  const parentThreadId = namedCodexSubagentParent(roster, agentId, rootThreadId)
  if (!roster || !parentThreadId) {
    return null
  }
  const epoch = journal.cursor().epoch
  const key = JSON.stringify([
    epoch,
    record.currentFence,
    head.linkId,
    home.path,
    parentThreadId,
    agentId
  ])
  let cache = cachedAssignments.get(journal)
  if (!cache) {
    cache = new Map()
    cachedAssignments.set(journal, cache)
  }
  signal.throwIfAborted()
  const held = cache.get(key)
  if (held) {
    return waitForPromiseWithSignal(held, signal)
  }
  if (cache.size >= MAX_CACHED_ASSIGNMENTS) {
    cache.delete(cache.keys().next().value!)
  }
  const recovered = (async () => {
    const lookupSignal = AbortSignal.timeout(30_000)
    const assignment = await readIndexedCodexSubagentAssignment({
      childThreadId: agentId,
      parentThreadId,
      codexHome: home.path,
      wslDistro: record.location.wslDistro,
      signal: lookupSignal
    })
    if (!assignment) {
      return null
    }
    return context.serialize(sessionId, async () => {
      lookupSignal.throwIfAborted()
      const currentRoster = await journal.reads.item(rosterItemId)
      const current = context.deps.store.getConversation(sessionId)
      const currentHead =
        current && agentSessionProviderHandleChainHead(current.providerHandleChain)
      const currentHome =
        session.child?.accountHome ?? current?.launchedAccount?.accountHome ?? current?.accountHome
      if (
        current?.provider !== 'codex' ||
        current.currentFence !== record.currentFence ||
        currentHead?.linkId !== head.linkId ||
        JSON.stringify(currentHome) !== JSON.stringify(home) ||
        journal.cursor().epoch !== epoch ||
        context.deps.sessionMembershipCurrent?.(sessionId) === false ||
        namedCodexSubagentParent(currentRoster, agentId, rootThreadId) !== parentThreadId
      ) {
        return null
      }
      let identity = codexNonMessageIdentity(
        parentThreadId,
        assignment.parentTurnId,
        assignment.callId
      )
      let existing = await journal.reads.itemBody(agentJournalItemKey(identity))
      if (!existing) {
        const imported = codexNonMessageIdentity(
          parentThreadId,
          assignment.parentTurnId,
          assignment.callId,
          true
        )
        existing = await journal.reads.itemBody(agentJournalItemKey(imported))
        if (existing) {
          identity = imported
        }
      }
      if (existing && existing.kind !== 'tool-call') {
        return null
      }
      if (existing?.kind === 'tool-call') {
        if (
          existing.name !== 'spawn_agent' ||
          !codexCollabRowAgentIds(existing.input).includes(agentId)
        ) {
          return null
        }
        if (
          existing.input &&
          typeof existing.input === 'object' &&
          'prompt' in existing.input &&
          typeof existing.input.prompt === 'string' &&
          existing.input.prompt.trim()
        ) {
          return existing.input.prompt === assignment.prompt ? assignment.prompt : null
        }
      }
      const body = codexJournalItem({
        type: 'collabAgentToolCall',
        id: assignment.callId,
        tool: 'spawnAgent',
        status: 'completed',
        receiverThreadIds: [agentId],
        prompt: assignment.prompt
      }).body
      if (!body || journal.cursor().epoch !== epoch) {
        return null
      }
      await journal.appendItem(identity, body, {
        fence: record.currentFence,
        turnScope: roster.turnScope ?? { kind: 'unknown' },
        ...(roster.agentId
          ? {
              agentId: roster.agentId,
              parentAgentId: roster.parentAgentId,
              producerKind: 'agent' as const
            }
          : {}),
        recovered: true
      })
      return assignment.prompt
    })
  })()
  const pending = cache
  pending.set(key, recovered)
  const evict = () => {
    if (pending.get(key) === recovered) {
      pending.delete(key)
    }
  }
  void recovered.then((value) => {
    if (value === null) {
      evict()
    }
  }, evict)
  return waitForPromiseWithSignal(recovered, signal)
}
