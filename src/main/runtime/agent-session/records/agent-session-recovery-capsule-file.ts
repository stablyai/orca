// The capsule's file: bounded reads, and durable replace-on-write so a crash leaves the old or the new file.

import { rm } from 'node:fs/promises'
import { readNodeFileWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { stringifyJsonWithinByteLimit } from '../../../../shared/json-stream/node-bounded-json-stringify'
import {
  durableWriteTempPath,
  removeStaleDurableWriteTempFiles,
  renameDurable,
  writeTempFileDurable
} from '../../../filesystem/durable-file-write'
import { withFileTransactionLock } from '../../../filesystem/file-transaction-lock'
import { storedAgentSessionResumeMarker } from '../../../../shared/agent-session/lifecycle/resume/agent-session-resume-marker'
import {
  normalizeState,
  parseState,
  type RecoveryCapsuleState
} from './agent-session-recovery-capsule-entries'

const MAX_CAPSULE_BYTES = 4 * 1024 * 1024

/** Crash-leftover temp files only; offers themselves have no expiry. */
const STALE_WRITE_TEMP_FILE_AGE_MS = 24 * 60 * 60 * 1000

export async function readRecoveryCapsuleState(filePath: string): Promise<RecoveryCapsuleState> {
  let raw: string
  try {
    raw = (await readNodeFileWithinLimit(filePath, MAX_CAPSULE_BYTES)).buffer.toString('utf8')
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return { entries: [], failed: [] }
    }
    throw error
  }
  return parseState(raw)
}

export async function writeRecoveryFileDurable(
  filePath: string,
  serialized: string,
  mode: 'publish' | 'probe' = 'publish'
): Promise<void> {
  if (mode === 'publish') {
    await removeStaleDurableWriteTempFiles(filePath, { minimumAgeMs: STALE_WRITE_TEMP_FILE_AGE_MS })
  }
  const tempPath = durableWriteTempPath(filePath)
  try {
    await writeTempFileDurable(tempPath, serialized, 0o600)
    if (mode === 'publish') {
      await renameDurable(tempPath, filePath)
    }
  } finally {
    const cleanup = rm(tempPath, { force: true })
    await (mode === 'probe' ? cleanup : cleanup.catch(() => {}))
  }
}

export async function publishRecoveryCapsuleState(
  filePath: string,
  records: Pick<RecoveryCapsuleState, 'entries' | 'failed'>,
  now: number,
  dismissedAt: number | undefined
): Promise<void> {
  await writeRecoveryFileDurable(filePath, serializeRecoveryCapsule(records, now, dismissedAt))
}

export function serializeRecoveryCapsule(
  records: Pick<RecoveryCapsuleState, 'entries' | 'failed'>,
  now: number,
  dismissedAt: number | undefined
): string {
  const { entries, failed } = normalizeState(records, now)
  const { serialized } = stringifyJsonWithinByteLimit(
    {
      version: 2,
      entries: entries.map((entry) => ({
        ...entry,
        marker: storedAgentSessionResumeMarker(entry.marker),
        ...(entry.replacement
          ? { replacement: storedAgentSessionResumeMarker(entry.replacement) }
          : {})
      })),
      ...(dismissedAt === undefined ? {} : { dismissedAt }),
      ...(failed.length === 0
        ? {}
        : {
            failed: failed.map((failure) => ({
              ...failure,
              marker: storedAgentSessionResumeMarker(failure.marker)
            }))
          })
    },
    MAX_CAPSULE_BYTES
  )
  return serialized
}

// Serialize same-capsule calls ahead of the cross-process file lock so reads and writes never self-contend.
export function createRecoveryCapsuleLock(
  filePath: string
): <T>(apply: () => Promise<T>) => Promise<T> {
  let tail: Promise<void> = Promise.resolve()
  return <T>(apply: () => Promise<T>): Promise<T> => {
    const run = tail.then(() => withFileTransactionLock(filePath, apply))
    tail = run.then(
      () => {},
      () => {}
    )
    return run
  }
}
