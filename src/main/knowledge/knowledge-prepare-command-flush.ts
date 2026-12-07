import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { knowledgeMemoryContextSchema } from '../../shared/knowledge/knowledge-memory-context'
import {
  parseKnowledgeDelegation,
  type KnowledgeDelegation
} from '../../shared/knowledge/knowledge-delegation'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { resolveOrcaSessionParty } from '../runtime/orchestration/addressing/orchestration-party'
import { knowledgeRemoteNativeContext } from './knowledge-remote-native-context'
import { knowledgeRemoteCalls } from './knowledge-remote-runtime'
import { optionalKnowledgeHostSessionAuthority } from './knowledge-host-session-authority'
import { knowledgeRuntime } from './knowledge-runtime'
import { readKnowledgeBotSessionDelegation } from './knowledge-bot-session-delegation'

export async function prepareKnowledgeCommandFlush(
  runtime: OrcaRuntimeService,
  sessionId: OrcaSessionId
): Promise<{ source: KnowledgeDelegation | null } | null> {
  const operation = { operation: 'memoryContext' as const, input: { at: 0, includeIndex: false } }
  const remote = knowledgeRemoteNativeContext(runtime, sessionId)
  if (remote) {
    const context = knowledgeMemoryContextSchema.parse(
      await knowledgeRemoteCalls(runtime).submit(operation, remote.captured)
    )
    remote.captured.assertCurrent()
    return context.available && context.writesEnabled ? { source: null } : null
  }
  return prepareLocalKnowledgeCommandFlush(runtime, sessionId)
}

async function prepareLocalKnowledgeCommandFlush(
  runtime: OrcaRuntimeService,
  sessionId: OrcaSessionId
): Promise<{ source: KnowledgeDelegation } | null> {
  const operation = { operation: 'memoryContext' as const, input: { at: 0, includeIndex: false } }
  const reader = readAgentSessionRecordStore()
  if (!reader) {
    return null
  }
  const authority = await optionalKnowledgeHostSessionAuthority(runtime, sessionId)
  if (!authority) {
    return null
  }
  const target = knowledgeRuntime()
  const context = knowledgeMemoryContextSchema.parse(
    await target.worker.call(
      { ...operation, registryDirectory: target.registryDirectory },
      authority
    )
  )
  if (!context.available || !context.writesEnabled) {
    return null
  }
  const party = resolveOrcaSessionParty(sessionId, runtime.getOrchestrationDb(), reader)
  const dispatch = runtime
    .getOrchestrationDb()
    .getActiveDispatchForIdentity(party.address, party.paneKey ?? undefined)
  const source = dispatch
    ? parseKnowledgeDelegation(dispatch.knowledge_audience)
    : await readKnowledgeBotSessionDelegation(runtime, sessionId)
  await authority.revalidate?.()
  if (!source) {
    return null
  }
  const { memoryFlush: _previous, ...original } = source
  return { source: original }
}
