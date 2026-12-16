import { createHash } from 'node:crypto'
import { stat } from 'node:fs/promises'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import type { NativeChatLineDecoder } from '../../../../native-chat/transcript-tail-reader'
import type { nativeChatTurnEvidenceObserverForAgent } from '../../../../native-chat/transcript-decoding/transcript-turn-evidence'
import { readZstdNativeChatTranscriptTailFile } from '../../../../native-chat/transcript-streaming/transcript-zstd-tail-reader'
import { readLocalTranscriptPathBoundaryCheckpoint } from './worker-transcript-local-checkpoint'
import {
  localWorkerTranscriptSourceIdentity,
  transcriptVersionStamp
} from './worker-transcript-source-identity'
import {
  MAX_TRANSCRIPT_SCAN_BYTES,
  recordWarnings,
  sourceChanged
} from './worker-transcript-local-read'
import type {
  CompressedTranscriptOlderBoundary,
  LocalTranscriptReadResult,
  TranscriptOlderBoundary
} from './worker-transcript-local-read-types'

type CompressedPageArgs = {
  limit: number
  decode: NativeChatLineDecoder
  turnObserver: ReturnType<typeof nativeChatTurnEvidenceObserverForAgent>
  keep: (messages: readonly NativeChatMessage[], lineOffsets: readonly number[]) => number
}

/** A compressed transcript can't be read from mid-file, so its pages end at decompressed offsets. */
export async function readCompressedLocalWorkerTranscriptPage(
  filePath: string,
  args: CompressedPageArgs & { endingAt?: TranscriptOlderBoundary }
): Promise<LocalTranscriptReadResult> {
  const { endingAt } = args
  // A plain file's cursor names raw bytes, which mean nothing in the decompressed text.
  if (endingAt && !('compressed' in endingAt)) {
    return sourceChanged()
  }
  try {
    return await readCompressedPage(filePath, args, endingAt)
  } catch (error) {
    // An archive replaced or moved away under the read fails it; that's the cursor's history gone.
    if (endingAt && (await archiveVersionMoved(filePath, endingAt.version))) {
      return sourceChanged()
    }
    throw error
  }
}

async function readCompressedPage(
  filePath: string,
  args: CompressedPageArgs,
  endingAt: CompressedTranscriptOlderBoundary | undefined
): Promise<LocalTranscriptReadResult> {
  const before = await readArchiveVersion(filePath)
  if (!before) {
    return { ok: false, reason: 'transcript_unreadable', warnings: [] }
  }
  if (endingAt && before.version !== endingAt.version) {
    return sourceChanged()
  }
  const observe = args.turnObserver?.observe
  const page = await readZstdNativeChatTranscriptTailFile(filePath, args.limit, args.decode, {
    ...(endingAt ? { endOffset: endingAt.offset } : {}),
    ...(observe ? { onDecodedLine: observe } : { sourceOrder: true }),
    maxRecordBytes: MAX_TRANSCRIPT_SCAN_BYTES
  })
  const offsets = page.messageOffsets ?? page.messages.map((message) => message.transcriptOrder!)
  // An offset left on a message would count toward the response bound and could move the page end.
  const messages = page.messageOffsets ? page.messages : page.messages.map(withoutSourceOrder)
  const dropped = messages.length - args.keep(messages, offsets)
  const older: CompressedTranscriptOlderBoundary | null =
    page.hasMore || dropped > 0
      ? { compressed: true, offset: offsets[dropped]!, version: before.version }
      : null
  const boundaryCheckpoint = await readLocalTranscriptPathBoundaryCheckpoint(
    filePath,
    before.identity,
    page.consumedTo
  )
  if (!boundaryCheckpoint || (await readArchiveVersion(filePath))?.version !== before.version) {
    return sourceChanged()
  }
  const turn =
    page.malformedRecordCount || page.oversizedRecordCount
      ? undefined
      : args.turnObserver?.result(offsets)
  return {
    ok: true,
    filePath,
    sourceFingerprint: before.identity.fingerprint,
    boundaryCheckpoint,
    messages,
    nextOffset: page.consumedTo,
    // A record over the cap is left out with no entry at its place; only this flag shows it.
    limited: older !== null || Boolean(page.oversizedRecordCount),
    clipping: [],
    warnings: recordWarnings(page.malformedRecordCount, page.oversizedRecordCount),
    ...(turn ? { turn } : {}),
    older
  }
}

async function readArchiveVersion(filePath: string) {
  const stats = await stat(filePath, { bigint: true })
  const identity = localWorkerTranscriptSourceIdentity(stats)
  const stamp = transcriptVersionStamp(stats)
  return identity && stamp ? { identity, version: versionDigest(stamp) } : null
}

/** A lookup that fails other than with a missing file can't tell, so it answers no. */
async function archiveVersionMoved(filePath: string, version: string): Promise<boolean> {
  try {
    return (await readArchiveVersion(filePath))?.version !== version
  } catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
  }
}

function versionDigest(stamp: string): string {
  return createHash('sha256')
    .update('compressed-transcript-version-v1\0')
    .update(stamp)
    .digest('base64url')
    .slice(0, 32)
}

function withoutSourceOrder(message: NativeChatMessage): NativeChatMessage {
  const plain = { ...message }
  delete plain.transcriptOrder
  delete plain.transcriptOrderIndex
  return plain
}
