import { wslTranscriptFsRefusal } from '../transcript-filesystem/wsl-transcript-fs-error'
/** A damaged account-local store cannot prove the conversation is missing from other accounts. */
export class TranscriptCandidateReadError extends Error {}

/** Failures a transcript read reports as its result: an unavailable WSL mount, an unreadable store. */
export function transcriptResolutionRefusal(error: unknown): Error {
  return error instanceof TranscriptCandidateReadError ? error : wslTranscriptFsRefusal(error)
}

export async function findReadableTranscriptCandidate<T, R>(
  candidates: readonly T[],
  lookup: (candidate: T) => Promise<R | null>
): Promise<R | null> {
  let unreadable: TranscriptCandidateReadError | undefined
  for (const candidate of candidates) {
    try {
      const found = await lookup(candidate)
      if (found !== null) {
        return found
      }
    } catch (error) {
      if (!(error instanceof TranscriptCandidateReadError)) {
        throw error
      }
      unreadable ??= error
    }
  }
  if (unreadable) {
    throw unreadable
  }
  return null
}
