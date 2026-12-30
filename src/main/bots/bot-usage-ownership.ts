import type { AgentSessionConversationKeys } from '../runtime/agent-session/records/agent-session-conversation-key-index'
import type { AgentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { isNativeLocalLocation } from '#shared/execution-host/execution-host'
import type { BotUsageOwnershipRows } from './bot-usage-ownership-rows'
import { exposeUtcTimestamp } from '../runtime/orchestration/db/utc-timestamp'
import { chatPaneKeySessionId } from '#shared/agent-session/view/structured-agent-session-projection'

export const usageAliasKey = (provider: string, nativeId: string) =>
  JSON.stringify([provider, nativeId])
export const nativeUsageAliases: AgentSessionConversationKeys = (record) =>
  isNativeLocalLocation(record.location)
    ? record.providerHandleChain.map(({ handle }) => usageAliasKey(handle.agent, handle.nativeId))
    : []

export function usageOriginProven(
  record: AgentSessionConversationView,
  provider: string,
  nativeId: string,
  notBefore = 0
): boolean {
  const first = record.providerHandleChain.find(
    ({ handle }) => handle.agent === provider && handle.nativeId === nativeId
  )
  return (
    first?.origin === 'created' && record.createdAt >= notBefore && first.observedAt >= notBefore
  )
}

/** A session reused outside this bot's graph, and work started beneath it, has no exclusive owner. */
export function botUsageOwnership(
  rows: BotUsageOwnershipRows,
  dispatchIds: readonly string[],
  rootOf: (id: string) => string
): { excluded: Set<string>; startedAt: Map<string, number>; children: Map<string, string[]> } {
  const excluded = new Set<string>()
  const startedAt = new Map<string, number>()
  const children = new Map<string, string[]>()
  const allowed = new Set(dispatchIds)
  for (const { id, sessionId, createdAt } of rows.assignments) {
    const root = rootOf(sessionId)
    if (!allowed.has(id)) {
      excluded.add(root)
    }
    const at = Date.parse(exposeUtcTimestamp(createdAt) ?? '')
    if (!Number.isFinite(at)) {
      excluded.add(root)
    } else {
      startedAt.set(root, Math.min(startedAt.get(root) ?? Infinity, at))
    }
  }
  const creatorByWorker = new Map<string, string>()
  for (const link of rows.links) {
    if (!link.assigneeOrcaSessionId) {
      continue
    }
    const creatorSession =
      link.creatorOrcaSessionId ??
      (link.creatorPaneKey ? chatPaneKeySessionId(link.creatorPaneKey) : null)
    if (!creatorSession) {
      excluded.add(rootOf(link.assigneeOrcaSessionId))
      continue
    }
    const creator = rootOf(creatorSession)
    const child = rootOf(link.assigneeOrcaSessionId)
    const previousCreator = creatorByWorker.get(child)
    if (previousCreator !== undefined && previousCreator !== creator) {
      excluded.add(child)
    }
    creatorByWorker.set(child, creator)
    const entries = children.get(creator)
    if (entries) {
      entries.push(child)
    } else {
      children.set(creator, [child])
    }
  }
  excludeUsageDescendants(excluded, children)
  return { excluded, startedAt, children }
}

export function excludeUsageDescendants(
  excluded: Set<string>,
  children: ReadonlyMap<string, readonly string[]>
): void {
  const queue = [...excluded]
  for (let index = 0; index < queue.length; index++) {
    for (const child of children.get(queue[index]) ?? []) {
      if (excluded.has(child)) {
        continue
      }
      excluded.add(child)
      queue.push(child)
    }
  }
}
