import { open, rm } from 'node:fs/promises'
import { errnoCodeOrUnknown } from '#shared/errors/errno-code'
import { renameDurable } from '../../filesystem/durable-file-write'

const WINDOWS_RETRYABLE_UNLINK_CODES = new Set(['EBUSY', 'EPERM', 'EACCES'])
const UNLINK_RETRY_DELAYS_MS = [15, 45, 100]

function createCopyAbortError(reason?: unknown): Error {
  if (reason instanceof Error && reason.name === 'AbortError') {
    return reason
  }
  const error = new Error(
    reason instanceof Error && reason.message ? reason.message : 'Conversation copy aborted.'
  )
  error.name = 'AbortError'
  return error
}

function assertCopyNotAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw createCopyAbortError(signal.reason)
  }
}

/** Async best-effort `.tmp` cleanup with brief retries for Windows handle release lag. */
export async function removeTranscriptTempFile(temporaryPath: string): Promise<void> {
  for (let attempt = 0; attempt <= UNLINK_RETRY_DELAYS_MS.length; attempt += 1) {
    try {
      await rm(temporaryPath, { force: true })
      return
    } catch (error) {
      const retryable =
        process.platform === 'win32' &&
        WINDOWS_RETRYABLE_UNLINK_CODES.has(errnoCodeOrUnknown(error))
      const delayMs = UNLINK_RETRY_DELAYS_MS[attempt]
      if (!retryable || delayMs === undefined) {
        return
      }
      await new Promise<void>((resolve) => setTimeout(resolve, delayMs))
    }
  }
}

/** Serialize one record at a time with abort checks, then publish the fsynced file atomically. */
export async function publishClaudeConversationTranscript(
  temporaryPath: string,
  destination: string,
  entries: Iterable<unknown> | AsyncIterable<unknown>,
  signal?: AbortSignal
): Promise<void> {
  assertCopyNotAborted(signal)
  const handle = await open(temporaryPath, 'wx', 0o600)
  let published = false
  try {
    try {
      for await (const entry of entries) {
        assertCopyNotAborted(signal)
        await handle.writeFile(`${JSON.stringify(entry)}\n`, 'utf8')
      }
      assertCopyNotAborted(signal)
      await handle.sync()
    } finally {
      await handle.close().catch(() => undefined)
    }
    assertCopyNotAborted(signal)
    await renameDurable(temporaryPath, destination)
    published = true
  } finally {
    if (!published) {
      await removeTranscriptTempFile(temporaryPath)
    }
  }
}
