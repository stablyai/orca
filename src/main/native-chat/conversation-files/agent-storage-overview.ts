import { lstat } from 'node:fs/promises'
import { join, relative, resolve, sep } from 'node:path'
import { openDirectory } from '../../../shared/open-directory'
import { scanWorkspaceSpaceEntryTree } from '../../../shared/workspace-disk-space/workspace-space-entry-traversal'
import { WorkspaceSpaceScanCapacityError } from '../../../shared/workspace-disk-space/workspace-space-scan-budget'
import type {
  AgentStorageOverview,
  AgentStorageTotals
} from '../../../shared/workspace-cleanup/workspace-cleanup-profile-storage'

export type { AgentStorageOverview } from '../../../shared/workspace-cleanup/workspace-cleanup-profile-storage'

const MAX_SCAN_ENTRIES = 1_000_000
const MAX_SCAN_MS = 120_000

export async function inspectAgentStorage(
  stateDirectory: string,
  signal?: AbortSignal
): Promise<AgentStorageOverview> {
  const root = resolve(stateDirectory)
  if (!(await lstat(root)).isDirectory()) {
    throw new Error('Storage overview requires a real profile directory, not a symlink')
  }
  const totalInodes = new Set<string>()
  const groupInodes = new Map<string, Set<string>>()
  const groups = new Map<string, AgentStorageTotals>()
  let uniqueAllocatedBytes = 0
  let referencedBytes = 0
  let scannedEntries = 0
  let partial = false
  let allocation: AgentStorageOverview['allocation'] = 'blocks'
  let skippedEntries = 0
  const startedAt = performance.now()
  const checkCancelled = (): void => {
    signal?.throwIfAborted()
    if (scannedEntries >= MAX_SCAN_ENTRIES || performance.now() - startedAt >= MAX_SCAN_MS) {
      throw new RangeError('Profile storage scan reached its metadata budget')
    }
  }
  try {
    const scan = await scanWorkspaceSpaceEntryTree({
      rootPath: root,
      rootName: 'profile',
      concurrency: 2,
      limits: { maxEntries: 100_000, maxRetainedBytes: 16 * 1024 * 1024 },
      signal,
      entryName: (entry: { name: string }) => entry.name,
      joinPath: join,
      readDirectory: openDirectory,
      checkCancelled,
      createCancellationError: () => new Error('Storage scan cancelled'),
      isCancellationError: (error) => signal?.aborted === true || error instanceof RangeError,
      classifyEntry: async (path) => {
        const info = await lstat(path, { bigint: true })
        checkCancelled()
        scannedEntries++
        const fallback = process.platform === 'win32' && info.blocks === 0n && info.size > 0n
        if (fallback) {
          allocation = 'file-size-fallback'
        }
        const bytes = Number(fallback ? info.size : info.blocks * 512n)
        referencedBytes += bytes
        const inode = info.ino === 0n ? path : `${info.dev}:${info.ino}`
        const shared = info.nlink > 1n && !info.isDirectory() && info.ino !== 0n
        if (!shared || !totalInodes.has(inode)) {
          if (shared) {
            if (totalInodes.size >= 250_000) {
              throw new RangeError(
                'Profile has too many hardlinked files to scan safely; scan a smaller directory'
              )
            }
            totalInodes.add(inode)
          }
          uniqueAllocatedBytes += bytes
        }
        const group = relative(root, path).split(sep)[0]
        if (group) {
          let seen = groupInodes.get(group)
          if (!seen) {
            if (groups.size >= 10_000) {
              throw new RangeError('Profile has too many top-level storage groups')
            }
            seen = new Set()
            groupInodes.set(group, seen)
            groups.set(group, { referencedBytes: 0, uniqueAllocatedBytes: 0, skippedEntries: 0 })
          }
          const totals = groups.get(group)
          if (totals) {
            totals.referencedBytes += bytes
            if (!shared || !seen.has(inode)) {
              if (shared) {
                seen.add(inode)
              }
              totals.uniqueAllocatedBytes += bytes
            }
          }
        }
        return {
          kind: info.isSymbolicLink() ? 'symlink' : info.isDirectory() ? 'directory' : 'file',
          sizeBytes: bytes
        }
      }
    })
    skippedEntries = scan.skippedEntryCount
    for (const entry of scan.children ?? []) {
      const totals = groups.get(entry.name)
      if (totals) {
        totals.skippedEntries = entry.skippedEntryCount
      }
    }
  } catch (error) {
    if (
      signal?.aborted ||
      !(error instanceof RangeError || error instanceof WorkspaceSpaceScanCapacityError)
    ) {
      throw error
    }
    partial = true
  }
  return {
    stateDirectory: root,
    totals: { referencedBytes, uniqueAllocatedBytes, skippedEntries },
    entries: [...groups]
      .map(([name, totals]) => ({ name, ...totals }))
      .sort((a, b) => b.uniqueAllocatedBytes - a.uniqueAllocatedBytes),
    partial: partial || skippedEntries > 0,
    scannedEntries,
    allocation
  }
}
