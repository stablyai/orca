import {
  agentSessionRefusalError,
  isAgentSessionRefusalError
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { pickAllowedEnv } from '../../../ai-vault/scan-service/session-scanner-service-env'
import type { JournalSqlDatabase } from '../../agent-session-journal/database/journal-sql-database'
import {
  ADOPTED_DESTINATION_CHANGED,
  ADOPTED_SOURCE_CHANGED,
  type AdoptedHistoryInstall
} from '../../agent-session-journal/history-import/journal-adopted-source-witness'
import { admitClaudeImportInstall } from '../../agent-session-journal/history-import/journal-claude-import-admission'
import { claudeImportSnapshotDirectory } from '../../agent-session-journal/history-import/journal-claude-import-snapshot'
import { prepareClaudeImport } from '../../agent-session-journal/history-import/journal-claude-import-worker'
import type { AgentSessionAttachParams, AttachedJournal } from './structured-agent-session-attach'

export type TranscriptPreparationOptions = {
  snapshotStorage: Pick<JournalSqlDatabase, 'stateDirectory' | 'scheduleSnapshotReclaim'>
  launchEnv?: NodeJS.ProcessEnv
  resolveClaudeLaunchEnvironment?: () => Promise<Record<string, string>>
  signal?: AbortSignal
}

export type ClaudeAdoption = {
  apply<T>(
    journal: AttachedJournal['journal'],
    write: (encodedItems: Uint8Array, proof: AdoptedHistoryInstall) => Promise<T>
  ): Promise<T | undefined>
  close(): Promise<void>
}

function failureCode(error: unknown): unknown {
  return error instanceof Error && 'code' in error ? error.code : undefined
}

function refuseUnreadableTranscript(error: unknown, signal?: AbortSignal): never {
  throwIfSignalAborted(signal)
  if (isAgentSessionRefusalError(error)) {
    throw error
  }
  throw agentSessionRefusalError(
    'agent_session_identity_required',
    { reason: 'transcriptUnreadable' },
    error instanceof Error ? error.message : String(error)
  )
}

export async function prepareClaudeAdoption(
  adopt: NonNullable<AgentSessionAttachParams['adopt']>,
  options: TranscriptPreparationOptions
): Promise<ClaudeAdoption> {
  if (!adopt.transcriptPath) {
    throw agentSessionRefusalError('agent_session_identity_required', {
      reason: 'transcriptNotFound'
    })
  }
  const flag = 'CLAUDE_CODE_DISABLE_PRECOMPACT_SKIP'
  const { signal } = options
  let launchEnv: Record<string, string>
  try {
    launchEnv = await waitForPromiseWithSignal(
      options.resolveClaudeLaunchEnvironment?.() ?? Promise.resolve({}),
      signal
    )
  } catch (error) {
    refuseUnreadableTranscript(error, signal)
  }
  const input = {
    path: adopt.transcriptPath,
    directory: claudeImportSnapshotDirectory(options.snapshotStorage.stateDirectory),
    sessionId: adopt.providerHandle.nativeId,
    source: adopt.source,
    precompactFlag:
      pickAllowedEnv([flag], options.launchEnv ?? {}, process.platform)[flag] ??
      pickAllowedEnv([flag], launchEnv, process.platform)[flag]
  }
  let retry = true
  async function captureWithRetry() {
    while (true) {
      try {
        return await prepareClaudeImport(
          input,
          signal,
          undefined,
          options.snapshotStorage.scheduleSnapshotReclaim
        )
      } catch (error) {
        if (failureCode(error) !== ADOPTED_SOURCE_CHANGED || !retry) {
          refuseUnreadableTranscript(error, signal)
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
          const releaseInstall = await admitClaudeImportInstall(signal)
          try {
            const witness = await prepared.prove().catch((error: unknown) => {
              if (failureCode(error) === ADOPTED_SOURCE_CHANGED) {
                throw error
              }
              return refuseUnreadableTranscript(error, signal)
            })
            return await write(prepared.encodedItems, { witness, cursor, cancelled })
          } catch (error) {
            if (failureCode(error) === ADOPTED_DESTINATION_CHANGED) {
              return undefined
            }
            if (failureCode(error) !== ADOPTED_SOURCE_CHANGED) {
              throw error
            }
            if (!retry) {
              refuseUnreadableTranscript(error, signal)
            }
            retry = false
          } finally {
            releaseInstall()
          }
          // Release install admission before closing/recapturing so waiting active imports cannot deadlock.
          await prepared
            .close()
            .catch((closeError: unknown) => refuseUnreadableTranscript(closeError, signal))
          prepared = await captureWithRetry()
        }
      } finally {
        signal?.removeEventListener('abort', abort)
      }
    },
    close: () => prepared.close()
  }
}
