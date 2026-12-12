import { join } from 'node:path'
import {
  openTranscriptReadStream,
  wslGatedLstat
} from '../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { NOT_PINNED_REGULAR_FILE } from '../native-chat/transcript-filesystem/process/pinned-regular-file'
import { vibeObject } from './vibe-wire-values'
import { isVibeSourceFileError } from './vibe-stored-session-error'

export async function readVibeStoreJson(
  path: string,
  limit: number,
  signal?: AbortSignal
): Promise<unknown> {
  if (!(await wslGatedLstat(path, 'scan', signal)).isFile()) {
    throw new SyntaxError('Invalid Vibe session file')
  }
  const chunks: Buffer[] = []
  let bytes = 0
  try {
    for await (const chunk of openTranscriptReadStream(
      path,
      { regularFile: true },
      'scan',
      signal
    )) {
      const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk))
      bytes += data.length
      if (bytes > limit) {
        throw new SyntaxError('Vibe session metadata exceeds the read limit')
      }
      chunks.push(data)
    }
  } catch (error) {
    signal?.throwIfAborted()
    // The entry was replaced after the type check, or has a second link.
    if (error instanceof Error && 'code' in error && error.code === NOT_PINNED_REGULAR_FILE) {
      throw new SyntaxError('Invalid Vibe session file')
    }
    if (isVibeSourceFileError(error)) {
      // A stream read can omit the path after a successful open.
      error.path ??= path
    }
    throw error
  }
  let text: string
  try {
    // Keeps a byte-order mark, which JSON then rejects as before.
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks))
  } catch {
    throw new SyntaxError('Vibe session metadata is not valid UTF-8')
  }
  return JSON.parse(text)
}

export async function checkVibeStoreDirectory(directory: string, signal?: AbortSignal) {
  if (!(await wslGatedLstat(directory, 'scan', signal)).isDirectory()) {
    throw new SyntaxError('Invalid Vibe session directory')
  }
}

export async function readVibePointer(directory: string, signal?: AbortSignal) {
  await checkVibeStoreDirectory(directory, signal)
  return vibeObject(await readVibeStoreJson(join(directory, 'CURRENT'), 64 * 1024, signal))
}
