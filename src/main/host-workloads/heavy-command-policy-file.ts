import { randomUUID } from 'node:crypto'
import { rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { renameFileWithWindowsRetryAsync } from '../../shared/file-write/windows-retry-file-operations'
import { isHeavyCommandPolicy } from '../../shared/host-workloads/heavy-command-policy'
import type { HeavyCommandPolicy } from '../../shared/host-workloads/heavy-command-types'
import { ensureHeavyCommandDirectory } from './heavy-command-paths'

export function parseHeavyCommandPolicy(value: unknown): HeavyCommandPolicy {
  if (!isHeavyCommandPolicy(value)) {
    throw new Error('The saved host command policy is unreadable')
  }
  return {
    enabled: value.enabled,
    maxConcurrent: value.maxConcurrent,
    minimumAvailableMemoryBytes: value.minimumAvailableMemoryBytes,
    minimumFreeDiskBytes: value.minimumFreeDiskBytes,
    workerLimit: value.workerLimit,
    nodeHeapMiB: value.nodeHeapMiB,
    revision: value.revision
  }
}

export async function readSavedHeavyCommandPolicy(
  path: string
): Promise<HeavyCommandPolicy | null> {
  try {
    const { buffer, stats } = await readNodeFileWithinLimit(path, 4096, { regularFileOnly: true })
    if (process.getuid && stats.uid !== process.getuid()) {
      throw new Error('The host command policy owner changed')
    }
    const saved: unknown = JSON.parse(buffer.toString('utf8'))
    if (
      typeof saved !== 'object' ||
      saved === null ||
      !('schemaVersion' in saved) ||
      saved.schemaVersion !== 1
    ) {
      throw new Error('The saved host command policy version is unsupported')
    }
    return parseHeavyCommandPolicy(saved)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null
    }
    throw error
  }
}

export async function stageHeavyCommandPolicy(
  path: string,
  policy: HeavyCommandPolicy
): Promise<string> {
  await ensureHeavyCommandDirectory(dirname(path))
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`
  try {
    await writeFile(temporary, JSON.stringify({ schemaVersion: 1, ...policy }), {
      flag: 'wx',
      mode: 0o600
    })
    return temporary
  } catch (error) {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw error
  }
}

export function publishHeavyCommandPolicy(
  temporary: string,
  path: string,
  isCurrent: () => boolean
): Promise<boolean> {
  return renameFileWithWindowsRetryAsync(temporary, path, isCurrent)
}

export function discardStagedHeavyCommandPolicy(path: string): Promise<void> {
  return rm(path, { force: true })
}
