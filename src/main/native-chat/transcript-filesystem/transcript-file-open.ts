import { open, type FileHandle } from 'node:fs/promises'
import type { Stats } from 'node:fs'
import * as abort from '../../../shared/concurrency/abort-signal-reason'

export type TranscriptFileStats = Pick<Stats, 'size' | 'mtimeMs' | 'ctimeMs' | 'dev' | 'ino'>

export function transcriptFileStamp(stat: TranscriptFileStats): string {
  return JSON.stringify([stat.dev, stat.ino, stat.ctimeMs, stat.mtimeMs, stat.size])
}

export function openLocalTranscriptFile(
  path: string,
  expectedStamp?: string,
  signal?: AbortSignal
): Promise<FileHandle> {
  abort.throwIfSignalAborted(signal)
  const opened = open(path, 'r')
  const pending =
    expectedStamp === undefined
      ? opened
      : opened.then(async (handle) => {
          try {
            if (transcriptFileStamp(await handle.stat()) !== expectedStamp) {
              throw new Error('Transcript changed before opening')
            }
            return handle
          } catch (error) {
            await handle.close()
            throw error
          }
        })
  if (!signal) {
    return pending
  }
  return abort.waitForPromiseWithSignal(pending, signal).catch((error: unknown) => {
    void pending
      .then(
        (handle) => handle.close(),
        () => undefined
      )
      .catch(() => undefined)
    throw error
  })
}
