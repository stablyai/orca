import type { JournalForkInstall } from '../../agent-session-journal/journal-fork-stages'
import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import {
  agentSessionRefusalError,
  isAgentSessionRefusalError,
  refuse,
  type AgentSessionWireRefusal
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionAttachParams, AttachedJournal } from './structured-agent-session-attach'
import type { JournalReplacementItem } from '../../agent-session-journal/context-epochs/journal-epoch-replacement'
import { prepareLegacyTranscriptImport } from '../../agent-session-journal/history-import/journal-legacy-import'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import type { StructuredAgentSessionAttachContext } from './structured-agent-session-attach-context'
import {
  ADOPTED_DESTINATION_CHANGED,
  ADOPTED_SOURCE_CHANGED,
  type AdoptedHistoryInstall
} from '../../agent-session-journal/history-import/journal-adopted-source-witness'
import { claudeImportSnapshotDirectory } from '../../agent-session-journal/history-import/journal-claude-import-snapshot'
import { prepareClaudeImport } from '../../agent-session-journal/history-import/journal-claude-import-worker'
import type { JournalOperationReceipt } from '../../agent-session-journal/writing/journal-row-writer'
import { pickAllowedEnv } from '../../../ai-vault/scan-service/session-scanner-service-env'

type TranscriptPreparationOptions = {
  stateDirectory: string
  launchEnv?: NodeJS.ProcessEnv
  resolveClaudeLaunchEnvironment?: () => Promise<Record<string, string>>
  signal?: AbortSignal
}

export type PreparedAdoptedTranscript = JournalReplacementItem[] | ClaudeAdoption | null

type ClaudeAdoption = {
  apply<T>(
    journal: AttachedJournal['journal'],
    write: (items: JournalReplacementItem[], proof: AdoptedHistoryInstall) => Promise<T>
  ): Promise<T | undefined>
  close(): Promise<void>
}

export async function prepareCreateTranscript(
  context: StructuredAgentSessionAttachContext,
  params: AgentSessionAttachParams,
  record: AgentSessionRecord
) {
  if (!params.adopt || params.fork) {
    return { ok: true as const, items: null, close: undefined }
  }
  const database = context.deps.journalDatabase
  const sessionId = params.envelope.sessionId
  if (params.agent === 'claude' && params.adopt && (await database.sessionEpoch(sessionId))) {
    const head = await database.readers.point({ sessionId, operation: { kind: 'metadata' } })
    if (head.kind === 'metadata' && head.cursor.sequence > 1) {
      return { ok: true as const, items: null, close: undefined }
    }
  }
  const acquisition = context.runtimeState.acquireAborts.begin(params.envelope.sessionId)
  const prepared = await prepareAdoptedTranscript(params, {
    signal: acquisition.signal,
    stateDirectory: database.stateDirectory,
    launchEnv: record.launchEnv,
    resolveClaudeLaunchEnvironment: context.deps.resolveClaudeLaunchEnvironment
  })
  if (!prepared.ok) {
    acquisition.end()
    return prepared
  }
  return {
    ...prepared,
    async close() {
      try {
        await closeAdoptedTranscript(prepared.items)
      } finally {
        acquisition.end()
      }
    }
  }
}

export async function prepareAdoptedTranscript(
  params: AgentSessionAttachParams,
  options: TranscriptPreparationOptions
): Promise<
  { ok: true; items: PreparedAdoptedTranscript } | { ok: false; refusal: AgentSessionWireRefusal }
> {
  if (params.fork) {
    return { ok: true, items: null }
  }
  if (!params.adopt) {
    return { ok: true, items: null }
  }
  const { signal } = options
  try {
    throwIfSignalAborted(signal)
    if (params.agent === 'claude') {
      return { ok: true, items: await prepareClaudeAdoption(params.adopt, options) }
    }
    const items = await readAdoptedTranscript(params, signal)
    throwIfSignalAborted(signal)
    return { ok: true, items }
  } catch (error) {
    return {
      ok: false,
      refusal: isAgentSessionRefusalError(error)
        ? error.refusal
        : refuse(
            'agent_session_identity_required',
            { reason: 'transcriptUnreadable' },
            error instanceof Error ? error.message : String(error)
          )
    }
  }
}

export async function closeAdoptedTranscript(prepared: PreparedAdoptedTranscript): Promise<void> {
  if (prepared && !Array.isArray(prepared)) {
    await prepared.close()
  }
}

function failureCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

async function prepareClaudeAdoption(
  adopt: NonNullable<AgentSessionAttachParams['adopt']>,
  options: TranscriptPreparationOptions
): Promise<ClaudeAdoption> {
  if (!adopt.transcriptPath) {
    throw agentSessionRefusalError('agent_session_identity_required', {
      reason: 'transcriptNotFound'
    })
  }
  const flag = 'CLAUDE_CODE_DISABLE_PRECOMPACT_SKIP'
  const launchEnv = await waitForPromiseWithSignal(
    options.resolveClaudeLaunchEnvironment?.() ?? Promise.resolve(options.launchEnv ?? {}),
    options.signal
  )
  const input = {
    path: adopt.transcriptPath,
    directory: claudeImportSnapshotDirectory(options.stateDirectory),
    sessionId: adopt.providerHandle.nativeId,
    source: adopt.source,
    precompactFlag: pickAllowedEnv([flag], launchEnv, process.platform)[flag]
  }
  const { signal } = options
  let retry = true
  async function captureWithRetry() {
    while (true) {
      try {
        return await prepareClaudeImport(input, signal)
      } catch (error) {
        if (failureCode(error) !== ADOPTED_SOURCE_CHANGED || !retry) {
          throw error
        }
        retry = false
      }
    }
  }
  let prepared = await captureWithRetry()
  return {
    async apply(journal, write) {
      const cancelled = new Int32Array(new SharedArrayBuffer(4))
      const abort = () => Atomics.store(cancelled, 0, 1)
      signal?.addEventListener('abort', abort, { once: true })
      try {
        while (true) {
          throwIfSignalAborted(signal)
          const cursor = journal.cursor()
          if (cursor.sequence > 1) {
            return undefined
          }
          try {
            const witness = await prepared.prove()
            return await write(prepared.items, { witness, cursor, cancelled })
          } catch (error) {
            if (failureCode(error) === ADOPTED_DESTINATION_CHANGED) {
              return undefined
            }
            if (failureCode(error) !== ADOPTED_SOURCE_CHANGED) {
              throw error
            }
            if (!retry) {
              throw agentSessionRefusalError('agent_session_identity_required', {
                reason: 'transcriptUnreadable'
              })
            }
            retry = false
            await prepared.close()
            prepared = await captureWithRetry()
          }
        }
      } finally {
        signal?.removeEventListener('abort', abort)
      }
    },
    close: () => prepared.close()
  }
}

// Validate before a new record can claim the provider conversation.
async function readAdoptedTranscript(
  params: AgentSessionAttachParams,
  signal?: AbortSignal
): Promise<JournalReplacementItem[] | null> {
  const adopt = params.adopt
  if (!adopt) {
    return null
  }
  if (!adopt.transcriptPath) {
    throw agentSessionRefusalError('agent_session_identity_required', {
      reason: 'transcriptNotFound'
    })
  }
  const prepared = await prepareLegacyTranscriptImport({
    agent: params.agent,
    sessionId: adopt.providerHandle.nativeId,
    options: { filePath: adopt.transcriptPath, source: adopt.source, signal }
  })
  if (!prepared.ok) {
    throw isAgentSessionRefusalError(prepared.cause) ? prepared.cause : new Error(prepared.error)
  }
  if (prepared.items.length === 0) {
    throw agentSessionRefusalError('agent_session_identity_required', {
      reason: prepared.sourceEmpty ? 'transcriptNotFound' : 'transcriptUnreadable'
    })
  }
  return prepared.items
}

// Import before publication so visible history agrees with resumed provider context.
export async function importAdoptedTranscript(
  params: AgentSessionAttachParams,
  attached: AttachedJournal,
  record: AgentSessionRecord,
  prepared: PreparedAdoptedTranscript,
  options: {
    uncommittedCreate?: true
    store?: AgentSessionRecordStore
    receipt?: JournalOperationReceipt
    preparation?: TranscriptPreparationOptions
  } = {}
): Promise<JournalForkInstall | undefined> {
  if (params.fork) {
    const installation = await attached.journal.stageFork(params.fork.prepared, {
      fence: record.lease.runtimeFence,
      operationId: params.envelope.clientOperationId,
      fingerprint: params.envelope.payloadFingerprint,
      historyOrigin: params.fork.historyOrigin
    })
    if (options.uncommittedCreate) {
      return installation
    }
    if (!options.store) {
      throw new Error('fork adoption requires its record receipt owner')
    }
    let installed = false
    try {
      const receipt = options.store.conversationReceipts.forkBoundary(record.sessionId, {
        sessionId: params.fork.sessionId,
        itemId: params.fork.itemId,
        childBoundary: { kind: 'start' }
      })
      await params.fork.withAdmission(() =>
        attached.journal.write({ kind: 'fork-install' }, () => ({
          receipt,
          forkInstall: installation
        }))
      )
      installed = true
    } finally {
      if (!installed) {
        await attached.journal.abortFork(installation)
      }
    }
    return
  }
  if (params.adopt && attached.journal.cursor().sequence > 1) {
    return
  }
  if (params.agent === 'claude' && params.adopt) {
    let owned = prepared && !Array.isArray(prepared) ? prepared : undefined
    if (!owned) {
      if (!options.preparation) {
        throw new Error('Adopted Claude history requires host preparation.')
      }
      owned = await prepareClaudeAdoption(params.adopt, options.preparation)
    }
    try {
      await owned.apply(attached.journal, (items, adoptedHistory) =>
        attached.journal.write(
          {
            kind: 'epoch-replace',
            reason: 'legacy_import',
            fence: record.lease.runtimeFence,
            items,
            adoptedHistory
          },
          options.receipt && (() => ({ receipt: options.receipt }))
        )
      )
    } finally {
      await owned.close()
    }
    return
  }
  if (prepared && !Array.isArray(prepared)) {
    throw new Error('Claude history cannot be imported into another provider.')
  }
  if (options.uncommittedCreate) {
    // Rolled-back creates may leave unowned imported history.
    if (prepared || attached.journal.cursor().sequence > 1) {
      await attached.journal.write({
        kind: 'epoch-replace',
        reason: params.adopt ? 'legacy_import' : 'session_created',
        fence: record.lease.runtimeFence,
        items: prepared ?? []
      })
    }
    return
  }
  // Failed import must not close the conversation-owned journal.
  await applyAdoptedTranscript(params, attached, record, prepared, options.store)
  return undefined
}

async function applyAdoptedTranscript(
  params: AgentSessionAttachParams,
  attached: AttachedJournal,
  record: AgentSessionRecord,
  prepared: JournalReplacementItem[] | null,
  store?: AgentSessionRecordStore
): Promise<void> {
  const adopt = params.adopt
  // Preserve durable writes after the initial epoch row.
  if (!adopt || attached.journal.cursor().sequence > 1) {
    return
  }
  if (prepared) {
    await attached.journal.write(
      {
        kind: 'epoch-replace',
        reason: 'legacy_import',
        fence: record.lease.runtimeFence,
        items: prepared
      },
      undefined
    )
    return
  }
  if (!adopt.transcriptPath) {
    throw agentSessionRefusalError('agent_session_identity_required', {
      reason: 'transcriptNotFound'
    })
  }
  const read = await readAdoptedTranscript(params)
  if (!read?.length) {
    throw agentSessionRefusalError('agent_session_identity_required', {
      reason: 'transcriptUnreadable'
    })
  }
  await applyAdoptedTranscript(params, attached, record, read, store)
}
