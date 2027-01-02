import type { AiVaultSession } from '#shared/ai-vault/contracts/ai-vault-types'
import { createPrefixHasher } from '../parse-cache/session-resume-points'
import type { SessionParseResumePoint } from '../parse-cache/session-parse-cache-store'
import {
  throwIfAiVaultScanCancelled,
  waitForAiVaultScan
} from '../scan-lifecycle/ai-vault-scan-cancellation'
import type { ResumableSessionParseState, SessionFileCandidate } from '../session-scanner-types'
import { TranscriptMessageChannel } from './session-transcript-channel'
import { hasTranscriptConsumers, transcriptResumableOffsets } from './session-transcript-consumers'
import type { TranscriptReadStats } from './session-transcript-reader'
import type { PrefixHasher } from './transcript-prefix-hasher'

export type TranscriptReadArgs = {
  candidate: SessionFileCandidate
  platform: NodeJS.Platform
  stats?: TranscriptReadStats
  signal?: AbortSignal
  indexing?: boolean
  /** Complete consumer metadata before committing; the returned fold stays unmodified. */
  sessionForConsumers?: (session: AiVaultSession | null) => Promise<AiVaultSession | null>
}

export type ResumableTranscriptReadArgs = TranscriptReadArgs & {
  resume: SessionParseResumePoint | null
  stateFactory: (messages: TranscriptMessageChannel) => ResumableSessionParseState
}

export type ResumableTranscriptRead = {
  session: AiVaultSession | null
  resume: SessionParseResumePoint | null
}

export type OpenTranscriptRead = {
  channel: TranscriptMessageChannel
  state: ResumableSessionParseState
  startOffset: number
  prefixHash: PrefixHasher | null
  prefixOffsets: ReadonlySet<number> | undefined
}

/** Opens a read that goes on from `resume`, or from the start without one. */
export function beginResumableRead(
  args: ResumableTranscriptReadArgs,
  resume: SessionParseResumePoint | null,
  hashesPrefix: boolean
): OpenTranscriptRead {
  // Isolate cached state so failed reads cannot double-count lines on retry.
  const channel = resume ? resume.channel : new TranscriptMessageChannel()
  const state = resume ? resume.state.clone() : args.stateFactory(channel)
  const startOffset = resume ? resume.byteOffset : 0
  const stoppedBeforeRead = state.shouldStop?.() === true
  if (args.stats) {
    args.stats[stoppedBeforeRead ? 'earlyStopped' : resume ? 'incremental' : 'fullParses']++
  }

  // Hash only for consumers: they compare prefixes after a restart drops this resume point.
  const prefixHash = resume
    ? (resume.prefixHash?.copy() ?? null)
    : hashesPrefix && hasTranscriptConsumers()
      ? createPrefixHasher(args.candidate)
      : null
  const prefixOffsets =
    !resume && prefixHash ? nonEmpty(transcriptResumableOffsets(args.candidate)) : undefined
  channel.beginRead({
    candidate: args.candidate,
    indexing: args.indexing,
    signal: args.signal,
    mode: resume ? 'append' : 'replace',
    previousByteOffset: startOffset,
    identity: () => state.identity?.() ?? null,
    prefixOffsets
  })
  return { channel, state, startOffset, prefixHash, prefixOffsets }
}

/** Builds the session from what was read and hands it to the consumers. */
export async function publishResumableRead(
  args: ResumableTranscriptReadArgs,
  { channel, state }: OpenTranscriptRead,
  consumed: {
    byteOffset: number
    trailingPartialLine: string | null
    prefixHash: PrefixHasher | null
  }
): Promise<AiVaultSession | null> {
  state.touchFile(args.candidate.file)

  // Show an unterminated tail without caching or publishing it until the line is complete.
  let displayState = state
  if (consumed.trailingPartialLine !== null) {
    const partialLine = consumed.trailingPartialLine
    displayState = state.clone()
    channel.mute(() => displayState.consumeLine(partialLine))
  }

  throwIfAiVaultScanCancelled(args.signal)
  const session = await displayState.finalize(args.platform, { signal: args.signal })
  await completeForConsumers(args, session, (completed) =>
    channel.finishRead({
      session: completed,
      byteOffset: consumed.byteOffset,
      incomplete: false,
      prefixHash: consumed.prefixHash?.copy().digest('hex')
    })
  )
  return session
}

/** Reads a transcript that is always replaced as a whole, never resumed. */
export async function publishReplacementRead(
  args: TranscriptReadArgs,
  read: (
    channel: TranscriptMessageChannel
  ) => Promise<{ session: AiVaultSession | null; byteOffset: number }>
): Promise<AiVaultSession | null> {
  const channel = new TranscriptMessageChannel()
  channel.beginRead({
    candidate: args.candidate,
    indexing: args.indexing,
    signal: args.signal,
    mode: 'replace',
    previousByteOffset: 0
  })
  try {
    const { session, byteOffset } = await read(channel)
    await completeForConsumers(args, session, (completed) =>
      channel.finishRead({ session: completed, byteOffset, incomplete: false })
    )
    return session
  } catch (error) {
    closeFailedRead(channel, 0, error, args.signal)
    throw error
  }
}

/** Calls `publish` in the same step as the last cancel check, so a cancelled read is never published. */
export async function completeForConsumers(
  { sessionForConsumers, signal }: TranscriptReadArgs,
  session: AiVaultSession | null,
  publish: (completed: AiVaultSession | null) => void
): Promise<void> {
  const completed = sessionForConsumers
    ? await waitForAiVaultScan(sessionForConsumers(session), signal)
    : session
  throwIfAiVaultScanCancelled(signal)
  publish(completed)
}

/** Tells consumers that the read failed; throws instead of returning when the scan was cancelled. */
export function closeFailedRead(
  channel: TranscriptMessageChannel,
  byteOffset: number,
  error: unknown,
  signal: AbortSignal | undefined
): void {
  channel.finishRead({
    session: null,
    byteOffset,
    incomplete: true,
    cancelled: isCancelledRead(error, signal)
  })
  throwIfAiVaultScanCancelled(signal)
}

export function isCancelledRead(error: unknown, signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true || (error instanceof Error && error.name === 'AbortError')
}

function nonEmpty(offsets: ReadonlySet<number>): ReadonlySet<number> | undefined {
  return offsets.size > 0 ? offsets : undefined
}
