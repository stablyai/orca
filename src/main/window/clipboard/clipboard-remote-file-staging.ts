import { access, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  ensureOwnedTempStagingRoot,
  getOwnedTempStagingRoot,
  sweepExpiredOwnedDirectories
} from '../../filesystem/owned-temp-staging-root'
import { isFileMissing } from '../../../shared/errors/errno-code'

const REMOTE_CLIPBOARD_STAGING_ROOT_NAME = 'orca-clipboard-files'
const REMOTE_CLIPBOARD_LEGACY_PREFIX = 'orca-clipboard-file-'
const REMOTE_CLIPBOARD_MIGRATION_MARKER = '.legacy-cleanup-complete'
const REMOTE_CLIPBOARD_FILE_TTL_MS = 60 * 60 * 1000
// Why: compatibility cleanup must never restore O(shared temp root) work.
const REMOTE_CLIPBOARD_LEGACY_ENTRY_LIMIT = 4_096
const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const TRANSFER_DIRECTORY_PATTERN = new RegExp(`^\\d{1,16}-${UUID_PATTERN}$`, 'i')
const LEGACY_DIRECTORY_PATTERN = new RegExp(
  `^${REMOTE_CLIPBOARD_LEGACY_PREFIX}\\d{1,16}-${UUID_PATTERN}$`,
  'i'
)
export class RemoteClipboardStagingRootUnsafeError extends Error {
  constructor() {
    super('Remote clipboard staging root is unsafe')
    this.name = 'RemoteClipboardStagingRootUnsafeError'
  }
}

export function getRemoteClipboardStagingRoot(tempRoot: string): string {
  return getOwnedTempStagingRoot(tempRoot, REMOTE_CLIPBOARD_STAGING_ROOT_NAME)
}

export async function cleanupExpiredRemoteClipboardStaging(
  tempRoot: string,
  nowMs = Date.now()
): Promise<void> {
  let stagingRoot: string
  try {
    stagingRoot = await ensureRemoteClipboardStagingRoot(tempRoot)
  } catch {
    return
  }
  await sweepExpiredOwnedDirectories(stagingRoot, {
    nowMs,
    ttlMs: REMOTE_CLIPBOARD_FILE_TTL_MS,
    ownsEntry: isTransferDirectoryName
  })
}

export async function cleanupLegacyRemoteClipboardStaging(
  tempRoot: string,
  nowMs = Date.now()
): Promise<void> {
  let stagingRoot: string
  try {
    stagingRoot = await ensureRemoteClipboardStagingRoot(tempRoot)
  } catch {
    return
  }

  const markerPath = join(stagingRoot, REMOTE_CLIPBOARD_MIGRATION_MARKER)
  try {
    await access(markerPath)
    return
  } catch (error) {
    if (!isFileMissing(error)) {
      return
    }
  }

  const result = await sweepExpiredOwnedDirectories(tempRoot, {
    nowMs,
    ttlMs: REMOTE_CLIPBOARD_FILE_TTL_MS,
    ownsEntry: isLegacyTransferDirectoryName,
    entryLimit: REMOTE_CLIPBOARD_LEGACY_ENTRY_LIMIT
  })
  if (result.hasFreshDirectories || result.hasFailures) {
    return
  }
  // Removing entries frees space in the next bounded pass. Don't rescan unrelated files on every launch.
  if (!result.complete && result.hasRemovals) {
    return
  }
  await writeFile(markerPath, '', { flag: 'wx', mode: 0o600 }).catch(() => undefined)
}

async function ensureRemoteClipboardStagingRoot(tempRoot: string): Promise<string> {
  const stagingRoot = getRemoteClipboardStagingRoot(tempRoot)
  if (!(await ensureOwnedTempStagingRoot(stagingRoot))) {
    throw new RemoteClipboardStagingRootUnsafeError()
  }
  return stagingRoot
}

function isTransferDirectoryName(name: string): boolean {
  return TRANSFER_DIRECTORY_PATTERN.test(name)
}

function isLegacyTransferDirectoryName(name: string): boolean {
  return LEGACY_DIRECTORY_PATTERN.test(name)
}
