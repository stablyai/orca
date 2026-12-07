import { knowledgeAutomaticFlushEnabled } from './knowledge-automatic-flush-enabled'
import { prepareAutomaticKnowledgeFlush } from './knowledge-automatic-flush'
import { knowledgeCommandInput } from './knowledge-command-input'
import type { StructuredAgentSessionTurnContext } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import { renderKnowledgeSessionContext } from './knowledge-context-guidance'
import { knowledgeRemoteHostContext } from './knowledge-remote-host-context'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { readKnowledgeMemoryBinding } from './knowledge-storage-authority'
import { knowledgeMemoryContextSchema } from '../../shared/knowledge/knowledge-memory-context'
import { knowledgeDigest } from './knowledge-record-codec'
import { messageWords } from '../../shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import {
  knowledgeSessionIndexBasis,
  assertKnowledgeSessionIndexCurrent
} from './knowledge-session-index-basis'
import { knowledgeHostSessionAuthority } from './knowledge-host-session-authority'
import { knowledgeRuntime } from './knowledge-runtime'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { BoundedMap } from '../../shared/collections/bounded-map'

export type KnowledgeTurnContext = { text: string; given: () => void }
export type KnowledgeSessionContext = {
  automaticMemoryFlushEnabled: (sessionId: string) => boolean
  commandInput: NonNullable<StructuredAgentSessionTurnContext['commandInput']>
  automaticMemoryFlush: NonNullable<StructuredAgentSessionTurnContext['automaticMemoryFlush']>
  instructions: (record: AgentSessionRecord) => Promise<string | null>
  turn: (
    sessionId: string,
    message: AgentJournalMessageItem
  ) => Promise<KnowledgeTurnContext | null>
}
type PreparedContext = { text: string; indexKey?: string }

export function createKnowledgeSessionContext(
  runtime: OrcaRuntimeService
): KnowledgeSessionContext {
  const deliveredIndexes = new BoundedMap<string, string>({ maxEntries: 2000 })
  const context = async (
    sessionId: string,
    opening?: AgentJournalMessageItem,
    signal?: AbortSignal
  ): Promise<PreparedContext | null> => {
    try {
      const heldIndexKey = opening ? deliveredIndexes.get(sessionId) : undefined
      const remote = await knowledgeRemoteHostContext(runtime, sessionId, true, opening, signal, {
        turn: opening !== undefined,
        heldIndexKey
      })
      if (remote) {
        return remote.context
      }
      const authority = await knowledgeHostSessionAuthority(runtime, sessionId, opening, signal)
      authority.signal = signal
      const target = knowledgeRuntime()
      const binding = await readKnowledgeMemoryBinding(target, authority)
      if (!binding) {
        return null
      }
      authority.expectedBinding = { vaultId: binding.vaultId, revision: binding.revision }
      const record = readAgentSessionRecordStore()?.getRecord(sessionId)
      if (!record) {
        return null
      }
      const basis = await knowledgeSessionIndexBasis(runtime, record, signal)
      const key = knowledgeDigest(JSON.stringify([binding.vaultId, basis.contextKey]))
      const includeIndex = basis.at > 0 && heldIndexKey !== key
      const bot = runtime.bots.list().find((bot) => bot.id === authority.audience.botId)
      const projectKeys = bot?.projectId ? [bot.projectId] : []
      const result = knowledgeMemoryContextSchema.parse(
        await target.worker.call(
          {
            operation: 'memoryContext',
            registryDirectory: target.registryDirectory,
            input: {
              at: basis.at,
              includeIndex,
              contextKey: key,
              message: opening ? messageWords(opening).slice(0, 100000) : '',
              projectKeys
            }
          },
          authority
        )
      )
      await assertKnowledgeSessionIndexCurrent(runtime, sessionId, basis.contextKey, signal)
      await authority.revalidate?.()
      signal?.throwIfAborted()
      const text = renderKnowledgeSessionContext(
        result,
        includeIndex,
        projectKeys,
        opening !== undefined
      )
      return text
        ? {
            text,
            ...(includeIndex && result.privateAccess && result.index ? { indexKey: key } : {})
          }
        : null
    } catch {
      return null
    }
  }
  const bounded = (sessionId: string, opening?: AgentJournalMessageItem) => {
    const signal = AbortSignal.timeout(1000)
    let overrun: () => void
    const deadline = new Promise<null>((resolve) => {
      overrun = () => {
        console.warn('[knowledge] context preparation skipped: deadline', { sessionId })
        resolve(null)
      }
      signal.addEventListener('abort', overrun, { once: true })
    })
    const prepared = context(sessionId, opening, signal).finally(() =>
      signal.removeEventListener('abort', overrun)
    )
    return Promise.race([prepared, deadline])
  }
  return {
    commandInput: knowledgeCommandInput(runtime),
    automaticMemoryFlushEnabled: knowledgeAutomaticFlushEnabled(runtime),
    automaticMemoryFlush: prepareAutomaticKnowledgeFlush(runtime),
    instructions: async (record) => (await bounded(record.sessionId))?.text ?? null,
    turn: async (sessionId, message) => {
      const prepared = await bounded(sessionId, message)
      return prepared
        ? {
            text: prepared.text,
            given: () => {
              if (prepared.indexKey) {
                deliveredIndexes.set(sessionId, prepared.indexKey)
              }
            }
          }
        : null
    }
  }
}
