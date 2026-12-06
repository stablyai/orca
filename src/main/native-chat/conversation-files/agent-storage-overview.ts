import { lstat } from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import { join, resolve } from 'node:path'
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

export type AgentStorageScanLimits = { maxEntries?: number; maxMs?: number }

function scanLimit(value: number | undefined, maximum: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
    ? Math.min(value, maximum)
    : maximum
}

export async function inspectAgentStorage(
  stateDirectory: string,
  signal?: AbortSignal,
  limits: AgentStorageScanLimits = {}
): Promise<AgentStorageOverview> {
  const root = resolve(stateDirectory)
  if (!(await lstat(root)).isDirectory()) {
    throw new Error('Storage overview requires a real profile directory, not a symlink')
  }
  const totalInodes = new Set<string>()
  const groups = new Map<string, AgentStorageTotals>()
  let uniqueAllocatedBytes = 0
  let referencedBytes = 0
  let scannedEntries = 0
  let partial = false
  let allocation: AgentStorageOverview['allocation'] = 'blocks'
  let skippedEntries = 0
  const startedAt = performance.now()
  const maxEntries = scanLimit(limits.maxEntries, MAX_SCAN_ENTRIES)
  const maxMs = scanLimit(limits.maxMs, MAX_SCAN_MS)
  const entries: Dirent[] = []
  for await (const entry of await openDirectory(root)) {
    signal?.throwIfAborted()
    if (entries.length >= 10_000) {
      partial = true
      skippedEntries++
      break
    }
    entries.push(entry)
    groups.set(entry.name, { referencedBytes: 0, uniqueAllocatedBytes: 0, skippedEntries: 0 })
  }
  entries.sort(
    (a, b) => Number(a.isDirectory()) - Number(b.isDirectory()) || a.name.localeCompare(b.name)
  )
  for (let index = 0; index < entries.length; index++) {
    const entry = entries[index]
    const totals = groups.get(entry.name)!
    if (scannedEntries >= maxEntries) {
      totals.skippedEntries = 1
      skippedEntries++
      partial = true
      continue
    }
    const groupInodes = new Set<string>()
    const remaining = entries.length - index
    const entryLimit = Math.max(1, Math.floor((maxEntries - scannedEntries) / remaining))
    const timeLimit = Math.max(1, (maxMs - (performance.now() - startedAt)) / remaining)
    const groupStartedAt = performance.now()
    let groupEntries = 0
    const checkCancelled = (): void => {
      signal?.throwIfAborted()
      if (performance.now() - groupStartedAt >= timeLimit) {
        throw new RangeError('Profile storage group reached its metadata budget')
      }
    }
    try {
      const scan = await scanWorkspaceSpaceEntryTree({
        rootPath: join(root, entry.name),
        rootName: entry.name,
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
          if (groupEntries >= entryLimit) {
            throw new RangeError('Profile storage group reached its metadata budget')
          }
          groupEntries++
          const info = await lstat(path, { bigint: true })
          checkCancelled()
          scannedEntries++
          const fallback = process.platform === 'win32' && info.blocks === 0n && info.size > 0n
          if (fallback) {
            allocation = 'file-size-fallback'
          }
          const bytes = Number(fallback ? info.size : info.blocks * 512n)
          referencedBytes += bytes
          totals.referencedBytes += bytes
          const inode = info.ino === 0n ? path : `${info.dev}:${info.ino}`
          const shared = info.nlink > 1n && !info.isDirectory() && info.ino !== 0n
          if (!shared || !totalInodes.has(inode)) {
            if (shared) {
              if (totalInodes.size >= 250_000) {
                partial = true
                skippedEntries++
              } else {
                totalInodes.add(inode)
                uniqueAllocatedBytes += bytes
              }
            } else {
              uniqueAllocatedBytes += bytes
            }
          }
          if (!shared || !groupInodes.has(inode)) {
            if (shared) {
              groupInodes.add(inode)
            }
            totals.uniqueAllocatedBytes += bytes
          }
          return {
            kind: info.isSymbolicLink() ? 'symlink' : info.isDirectory() ? 'directory' : 'file',
            sizeBytes: bytes
          }
        }
      })
      totals.skippedEntries = scan.skippedEntryCount
    } catch (error) {
      if (
        signal?.aborted ||
        !(error instanceof RangeError || error instanceof WorkspaceSpaceScanCapacityError)
      ) {
        throw error
      }
      totals.skippedEntries++
      partial = true
    }
    skippedEntries += totals.skippedEntries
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
