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
import { indexedCodexAdoptionPath } from '../../conversation-adoption/codex-indexed-adoption'
import { prepareLegacyTranscriptImport } from '../../agent-session-journal/history-import/journal-legacy-import'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import type { StructuredAgentSessionAttachContext } from './structured-agent-session-attach-context'
import type { StructuredAgentSessionLogger } from '../host/structured-agent-session-logger'
import { copyNativeChatScratchFolder } from '../../conversation-files/native-chat-scratch-folder-copy'

export async function prepareCreateTranscript(
  context: StructuredAgentSessionAttachContext,
  params: AgentSessionAttachParams
) {
  const acquisition = context.runtimeState.acquireAborts.begin(params.envelope.sessionId)
  try {
    return await prepareAdoptedTranscript(params, acquisition.signal)
  } finally {
    acquisition.end()
  }
}

export async function prepareAdoptedTranscript(
  params: AgentSessionAttachParams,
  signal?: AbortSignal
): Promise<
  | { ok: true; items: JournalReplacementItem[] | null }
  | { ok: false; refusal: AgentSessionWireRefusal }
> {
  if (params.fork) {
    return { ok: true, items: null }
  }
  if (!params.adopt) {
    return { ok: true, items: null }
  }
  try {
    throwIfSignalAborted(signal)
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
  const sessionId = adopt.providerHandle.nativeId
  const read = (filePath: string, source = adopt.source) =>
    prepareLegacyTranscriptImport({
      agent: params.agent,
      sessionId,
      options: { filePath, source, signal }
    })
  if (params.agent === 'codex' && adopt.source?.conversationStore) {
    const head = await waitForPromiseWithSignal(
      indexedCodexAdoptionPath(
        adopt.source.conversationStore,
        sessionId,
        adopt.transcriptPath,
        signal
      ).catch(() => null),
      signal
    )
    throwIfSignalAborted(signal)
    // The destination may have the continuation without its parents. Only a complete import can replace the original.
    if (head) {
      const indexed = await read(head, { ...adopt.source, indexedCodexContinuation: true })
      throwIfSignalAborted(signal)
      if (indexed.ok && indexed.items.length > 0) {
        return indexed.items
      }
    }
  }
  const prepared = await read(adopt.transcriptPath)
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
  prepared: JournalReplacementItem[] | null,
  options: {
    uncommittedCreate?: true
    store?: AgentSessionRecordStore
    stateDirectory?: string
    logger?: StructuredAgentSessionLogger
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
    if (options.stateDirectory) {
      await copyNativeChatScratchFolder(
        options.stateDirectory,
        params.fork.sessionId,
        record.sessionId,
        params.fork.prepared.visualFiles,
        options.logger
      )
    }
    return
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
