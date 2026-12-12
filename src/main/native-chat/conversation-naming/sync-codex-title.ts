import { setTimeout as delay } from 'node:timers/promises'
import type {
  CodexTitleChoice,
  CodexTitleConflict
} from '../../../shared/agent-session/conversation-naming/codex-title-sync'
import { runKeyedSerializedOperation } from '../../../shared/concurrency/keyed-serialized-operations'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { readCodexChatName } from '../../ai-vault/scanners/codex/session-scanner-codex-title-index'
import {
  codexTitleComparison,
  codexTitleSource,
  matchesCodexTitlePublication,
  reconcileCodexTitle
} from '../../runtime/agent-session/records/codex-title-reconciliation'
import type { StructuredAgentSessionHostDeps } from '../agent-session-wire/host/structured-agent-session-host-types'

const titleOperations = new Map<string, Promise<void>>()

export function runCodexTitleNaming(
  record: AgentSessionRecord,
  drain: () => Promise<void>
): Promise<void> {
  return codexTitleSource(record)
    ? runKeyedSerializedOperation(titleOperations, record.sessionId, drain)
    : drain()
}

export async function publishCodexTitle(
  store: Pick<StructuredAgentSessionHostDeps['store'], 'getRecord' | 'updateRecord'>,
  record: AgentSessionRecord,
  name: string,
  previousName: string | undefined,
  attemptedNames: ReadonlySet<string>,
  publish: () => Promise<true | void> | undefined
): Promise<true | void> {
  const source = codexTitleSource(record)
  if (!source) {
    return publish()
  }
  const publication = {
    source: source.key,
    linkId: source.linkId,
    name,
    revision: record.codexTitleRevision ?? 0
  }
  const current = store.getRecord(record.sessionId)
  if (
    !current ||
    !matchesCodexTitlePublication(current, publication) ||
    !(await canPublishCodexTitle(current, previousName, attemptedNames))
  ) {
    return
  }
  const latest = store.getRecord(record.sessionId)
  if (!latest || !matchesCodexTitlePublication(latest, publication)) {
    return
  }
  if ((await publish()) !== true) {
    return
  }
  await store.updateRecord(record.sessionId, {
    kind: 'confirm-codex-title-publication',
    publication
  })
  return true
}

/** An explicit Orca rename can already write through to Codex. Leave a competing edit for the chooser. */
export async function canPublishCodexTitle(
  record: AgentSessionRecord,
  previousName?: string,
  attemptedNames?: ReadonlySet<string>
): Promise<boolean> {
  const source = codexTitleSource(record)
  if (!source) {
    return true
  }
  const base = codexTitleComparison(record, source.key)
  let external = await readCodexChatName(source.home, source.thread)
  if (external == null) {
    await delay(100)
    external = await readCodexChatName(source.home, source.thread)
  }
  if (!external) {
    return external === null && record.codexTitleBaseline?.source !== source.key
  }
  return (
    external === (base ? base.external : previousName) ||
    external === record.conversationName ||
    attemptedNames?.has(external) === true
  )
}

export function syncCodexTitle(
  deps: Pick<StructuredAgentSessionHostDeps, 'store' | 'conversationNaming' | 'isBotHome'>,
  sessionId: string,
  choice?: CodexTitleChoice
): Promise<CodexTitleConflict | null | undefined> {
  return runKeyedSerializedOperation(titleOperations, sessionId, async () => {
    const { store } = deps
    const record = store.getRecord(sessionId)
    if (!record || deps.isBotHome?.(record.location.workspaceId)) {
      return null
    }
    if (store.readOnly) {
      if (choice) {
        throw new Error('Chat names are read-only on this host.')
      }
      return null
    }
    const source = codexTitleSource(record)
    if (!source) {
      return null
    }
    const external = await readCodexChatName(source.home, source.thread)
    const current = store.getRecord(sessionId)
    if (!external && choice) {
      throw new Error('The Codex thread name could not be read.')
    }
    if (!current) {
      return null
    }
    if (!external) {
      return undefined
    }
    const observation = { source: source.key, external, choice }
    const next = reconcileCodexTitle(current, observation)
    if (next.record === current) {
      return next.conflict
    }
    // The journal writer checks the pair again against intervening renames and provider switches.
    const saved = await store.updateRecord(sessionId, { kind: 'sync-codex-title', observation })
    if (
      saved.conversationName !== current.conversationName ||
      saved.conversationNameSource !== current.conversationNameSource
    ) {
      deps.conversationNaming?.publishName(saved.location.workspaceId, sessionId)
    }
    return reconcileCodexTitle(saved, { source: source.key, external }).conflict
  })
}
