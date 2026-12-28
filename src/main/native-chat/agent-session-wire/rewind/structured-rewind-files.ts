import { providerRelayRunLiveness } from '../../../provider-relay/app-provider-relays'
import type {
  AgentSessionRewindRecord,
  AgentSessionRewindResult
} from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { AgentSessionRewindReason } from '../../../../shared/agent-session/lifecycle/rewind/agent-session-rewind-reasons'
import type { StructuredAgentSessionMutationContext } from '../operations/structured-agent-session-mutation-context'
import { persistRewindRecord } from './structured-rewind-record'
import type { StructuredAgentSessionAdapter } from '../providers/structured-agent-session-adapter'

export function runStructuredProviderRewind(
  context: StructuredAgentSessionMutationContext,
  adapter: StructuredAgentSessionAdapter,
  input: { sessionId: string; fence: number; beforeTurnId: string },
  { nativeFiles, historyDigest }: { nativeFiles: boolean; historyDigest?: string }
) {
  const run = () =>
    adapter.rewind!({
      ...input,
      ...(historyDigest ? { historyDigest } : {}),
      ...(nativeFiles ? { restoreFiles: true } : {})
    })
  return nativeFiles ? context.rewindCheckpoints!.runNativeRestore!(input.sessionId, run) : run()
}

/** Verify checkpoint availability, idle workspace, and unlocked index before mutating the provider. */
export async function checkStructuredRewindFilesAvailability(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  itemId: string
): Promise<AgentSessionRewindReason | null> {
  if (!context.rewindCheckpoints) {
    return 'unsupported'
  }
  return context.rewindCheckpoints.preflightRestoreForRewind(sessionId, itemId)
}

export async function persistRefusedStructuredRewind(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  prepared: AgentSessionRewindRecord,
  reason: AgentSessionRewindReason
): Promise<void> {
  const fence = context.deps.store.requireWritableRecord(sessionId).lease.runtimeFence
  await persistRewindRecord(context.deps.store, sessionId, fence, {
    ...prepared,
    phase: 'refused',
    reason
  })
  const currentJournal = context.sessions.get(sessionId)?.journal
  if (currentJournal) {
    context.publish(sessionId, currentJournal)
  }
}

/** Persist provider-succeeded, restore files once in the live call, and record the outcome. */
export async function finalizeStructuredRewindFiles(
  context: StructuredAgentSessionMutationContext,
  sessionId: string,
  fence: number,
  prepared: AgentSessionRewindRecord,
  restoreFiles: boolean,
  native?: { ok: true; filesRestored?: boolean; filesRollbackIncomplete?: boolean }
): Promise<
  Pick<
    AgentSessionRewindResult,
    'filesRestored' | 'filesKeptOfUnknownAge' | 'filesRollbackIncomplete' | 'filesPartlyRestored'
  >
> {
  const { store } = context.deps
  if (native) {
    const result = {
      filesRestored: native.filesRestored === true,
      filesRollbackIncomplete: native.filesRollbackIncomplete === true
    }
    await persistRewindRecord(store, sessionId, fence, {
      ...prepared,
      phase: 'provider-succeeded',
      ...result
    })
    return result
  }
  await persistRewindRecord(store, sessionId, fence, {
    ...prepared,
    phase: 'provider-succeeded'
  })
  if (!restoreFiles || !context.rewindCheckpoints) {
    return {}
  }
  const restored = await context.rewindCheckpoints.restoreForRewind(
    sessionId,
    prepared.itemId,
    prepared.operationId
  )
  const filesPartlyRestored = restored.ok ? undefined : restored.partlyRestored
  const files = {
    filesRestored: restored.ok,
    ...(restored.ok && restored.keptFilesOfUnknownAge ? { filesKeptOfUnknownAge: true } : {}),
    ...(filesPartlyRestored ? { filesRollbackIncomplete: true, filesPartlyRestored } : {})
  }
  await persistRewindRecord(store, sessionId, fence, {
    ...prepared,
    phase: 'provider-succeeded',
    ...files
  })
  return files
}

/** Stop the old child so the next start resumes the fork or starts the fresh session. */
export async function stopForFork(
  context: StructuredAgentSessionMutationContext,
  sessionId: string
) {
  await context.stopAgent(sessionId, { cause: 'evict', resting: true })
  return { ok: true as const }
}

export const keptAgentAlive = async (record: Parameters<typeof providerRelayRunLiveness>[0]) =>
  (await providerRelayRunLiveness(record, { waitMs: 1_500, observe: true })) !== 'gone'
