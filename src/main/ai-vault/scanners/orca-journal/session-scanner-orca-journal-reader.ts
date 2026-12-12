import type { AiVaultSession } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { splitOrcaJournalSessionPath } from '../../../../shared/ai-vault/session-display/orca-journal-session-path'
import { shouldCaptureFullFirstUserPrompt } from '../../prompts/session-scanner-first-user-prompt'
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../../scan-lifecycle/ai-vault-scan-cancellation'
import { fileVersionStamp, type SessionFileCandidate } from '../../session-scanner-types'
import { TranscriptMessageChannel } from '../../transcripts/session-transcript-channel'
import {
  hasTranscriptConsumers,
  transcriptResumableCursor
} from '../../transcripts/session-transcript-consumers'
import type { TranscriptReadStats } from '../../transcripts/session-transcript-reader'
import {
  captureOrcaJournalSessionViaWorker,
  parseOrcaJournalSessionViaWorker
} from './session-scanner-orca-journal-worker'

/** Stream only new settled journal messages when every consumer's stored prefix hash still matches. */
export async function readOrcaJournalTranscript(args: {
  candidate: SessionFileCandidate
  platform: NodeJS.Platform
  allowResume: boolean
  stats?: TranscriptReadStats
  signal?: AbortSignal
  indexing?: boolean
  sessionForConsumers?: (session: AiVaultSession | null) => Promise<AiVaultSession | null>
}): Promise<AiVaultSession | null> {
  const orcaJournal = splitOrcaJournalSessionPath(args.candidate.file.path)
  if (!orcaJournal) {
    return null
  }
  throwIfAiVaultScanCancelled(args.signal)
  const { file } = args.candidate
  const resume =
    args.allowResume && hasTranscriptConsumers() ? transcriptResumableCursor(args.candidate) : null
  const channel = new TranscriptMessageChannel()
  let readBegun = false
  let begunOffset = 0

  const parsePreviewOnly = async (): Promise<AiVaultSession | null> => {
    if (args.stats) {
      args.stats.fullParses++
    }
    const session = await parseOrcaJournalSessionViaWorker({
      ...orcaJournal,
      platform: args.platform,
      fullFirstUserPrompt: shouldCaptureFullFirstUserPrompt(),
      folderWorkspacePathsById: args.candidate.folderWorkspacePathsById,
      signal: args.signal
    })
    if (args.sessionForConsumers) {
      await waitForAiVaultScan(args.sessionForConsumers(session), args.signal)
      throwIfAiVaultScanCancelled(args.signal)
    }
    return session
  }

  try {
    if (!hasTranscriptConsumers()) {
      return await parsePreviewOnly()
    }

    if (resume === null) {
      channel.beginRead({
        candidate: args.candidate,
        mode: 'replace',
        previousByteOffset: 0,
        indexing: args.indexing,
        signal: args.signal
      })
      readBegun = true
      if (!channel.active) {
        return await parsePreviewOnly()
      }
      if (args.stats) {
        args.stats.fullParses++
      }
      const captured = await captureOrcaJournalSessionViaWorker({
        ...orcaJournal,
        platform: args.platform,
        folderWorkspacePathsById: args.candidate.folderWorkspacePathsById,
        signal: args.signal
      })
      for (const message of captured.messages) {
        throwIfAiVaultScanCancelled(args.signal)
        channel.push(message)
        await waitForAiVaultScan(channel.drain(), args.signal)
      }
      const consumerSession = args.sessionForConsumers
        ? await waitForAiVaultScan(args.sessionForConsumers(captured.session), args.signal)
        : captured.session
      throwIfAiVaultScanCancelled(args.signal)
      channel.finishRead({
        session: consumerSession,
        byteOffset: captured.committedSequence ?? fileVersionStamp(file) ?? 0,
        incomplete: false,
        prefixHash: captured.prefixHash
      })
      return captured.session
    }

    const captured = await captureOrcaJournalSessionViaWorker({
      ...orcaJournal,
      platform: args.platform,
      folderWorkspacePathsById: args.candidate.folderWorkspacePathsById,
      resume: { afterSequence: resume.byteOffset, prefixHash: resume.prefixHash },
      signal: args.signal
    })
    const mode = captured.mode ?? 'replace'
    const previousByteOffset =
      mode === 'append' ? (captured.previousSequence ?? resume.byteOffset) : 0
    if (args.stats) {
      if (mode === 'append') {
        args.stats.incremental++
      } else {
        args.stats.fullParses++
      }
    }
    begunOffset = previousByteOffset
    channel.beginRead({
      candidate: args.candidate,
      mode,
      previousByteOffset,
      indexing: args.indexing,
      signal: args.signal
    })
    readBegun = true
    for (const message of captured.messages) {
      throwIfAiVaultScanCancelled(args.signal)
      channel.push(message)
      await waitForAiVaultScan(channel.drain(), args.signal)
    }
    const consumerSession = args.sessionForConsumers
      ? await waitForAiVaultScan(args.sessionForConsumers(captured.session), args.signal)
      : captured.session
    throwIfAiVaultScanCancelled(args.signal)
    channel.finishRead({
      session: consumerSession,
      byteOffset: captured.committedSequence ?? fileVersionStamp(file) ?? 0,
      incomplete: false,
      prefixHash: captured.prefixHash
    })
    return captured.session
  } catch (error) {
    const cancelled =
      args.signal?.aborted === true || (error instanceof Error && error.name === 'AbortError')
    if (!readBegun && !cancelled && hasTranscriptConsumers()) {
      channel.beginRead({
        candidate: args.candidate,
        mode: 'replace',
        previousByteOffset: 0,
        indexing: args.indexing,
        signal: args.signal
      })
    }
    channel.finishRead({
      session: null,
      byteOffset: begunOffset,
      incomplete: true,
      cancelled
    })
    throwIfAiVaultScanCancelled(args.signal)
    throw error
  }
}
