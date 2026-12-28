import { activeProviderContext } from '../../shared/agent-session/conversation-context/agent-session-provider-context'
import {
  isAgentSessionProviderHandleInNamespace,
  CLAUDE_STRUCTURED_HANDLE_NAMESPACE,
  CODEX_STRUCTURED_HANDLE_NAMESPACE
} from '../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { canonicalOrcaSessionId } from './orchestration/addressing/session-lineage/canonical-orca-session-id'
import type { OrchestrationDb } from './orchestration/db/orchestration-db'
import { resolveStructuredWorkerIdentityForSession } from './orchestration/terminal-authority/structured-sessions/structured-worker-authority'

export function botBudgetSessionSources(
  sessionId: string,
  readRecord: (id: string) => AgentSessionRecord | null | undefined,
  db: OrchestrationDb | null,
  aliasOwner?: (nativeId: string) => string | null,
  botOfRecord?: (id: string, record: AgentSessionRecord | null | undefined) => string | null
) {
  const pending = [sessionId]
  const seen = new Set<string>()
  const sources = new Set<string>()
  for (const id of pending) {
    if (seen.has(id)) {
      continue
    }
    seen.add(id)
    sources.add(`structured-session:${id}`)
    const root = isOrcaSessionId(id) ? canonicalOrcaSessionId(id) : id
    if (root !== id) {
      pending.push(root)
    }
    const worker = resolveStructuredWorkerIdentityForSession(id, db)
    if (worker) {
      const dispatchId =
        db?.workerTerminals.getWorkerTerminalResourceByHandle(worker.handle)?.owner_dispatch_id ??
        db?.dispatchLookup.getLatestDispatchForTerminal(worker.handle, worker.paneKey)?.id
      if (dispatchId) {
        sources.add(`dispatch:${dispatchId}`)
      }
    }
    const record = readRecord(id)
    const botId = botOfRecord?.(id, record)
    if (botId) {
      sources.add(`bot-owner:${botId}`)
    }
    const handle = record ? activeProviderContext(record).head?.handle : null
    if (handle) {
      if (isAgentSessionProviderHandleInNamespace(handle, CLAUDE_STRUCTURED_HANDLE_NAMESPACE)) {
        sources.add(`claude:${handle.nativeId}`)
      } else if (
        isAgentSessionProviderHandleInNamespace(handle, CODEX_STRUCTURED_HANDLE_NAMESPACE)
      ) {
        sources.add(`codex:${handle.nativeId}`)
      }
      const alias = aliasOwner?.(handle.nativeId)
      if (alias && readRecord(alias)?.provider === record?.provider) {
        pending.push(alias)
      }
    }
    const fork = record?.forkedFrom
    const inherited = fork?.botUsageOwner
    if (inherited && inherited.kind !== 'none') {
      for (const source of inherited.unmeteredSources ?? []) {
        sources.add(source)
      }
      if (inherited.dispatchId) {
        sources.add(`dispatch:${inherited.dispatchId}`)
      }
    }
    const parent = fork?.sessionId
    if (parent) {
      pending.push(parent)
    }
  }
  return [...sources]
}
