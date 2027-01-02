import type { Dirent } from 'node:fs'
import { extname, join } from 'node:path'
import type { AiVaultAgent, AiVaultScanIssue } from '#shared/ai-vault/contracts/ai-vault-types'
import type { SessionFileWalkOptions } from '../session-scanner-types'
import { wslGatedReaddir } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { isAbsentForUserError, isMissingTranscriptPathError } from './session-path-absence'

import {
  DIR_ENTRY_DIR,
  DIR_ENTRY_FILE,
  type CachedDirectoryLayout
} from './session-discovery-stat-cache'

export type DirectoryWalkListing = readonly Dirent[] | CachedDirectoryLayout

function isCachedDirectoryLayout(listing: DirectoryWalkListing): listing is CachedDirectoryLayout {
  return !Array.isArray(listing)
}

/** Collecting form for callers that want every match; bounded scans stream. */
export async function walkSessionFiles(
  dirPath: string,
  agent: AiVaultAgent,
  issues: AiVaultScanIssue[],
  options: SessionFileWalkOptions
): Promise<string[]> {
  const files: string[] = []
  await forEachSessionFile(dirPath, agent, issues, options, async (path) => {
    files.push(path)
  })
  return files
}

/** Streams matches to `onFile` so a bounded consumer never retains the whole tree. */
export async function forEachSessionFile(
  dirPath: string,
  _agent: AiVaultAgent,
  _issues: AiVaultScanIssue[],
  options: SessionFileWalkOptions,
  onFile: (path: string) => void | Promise<void>,
  depth = 0
): Promise<void> {
  await walkSessionDirectory(dirPath, options, onFile, depth)
}

export async function walkSessionDirectory(
  dirPath: string,
  options: SessionFileWalkOptions,
  onFile: (
    path: string,
    layout?: CachedDirectoryLayout,
    entryIndex?: number
  ) => void | Promise<void>,
  depth: number,
  readListing?: (dirPath: string, depth: number) => Promise<DirectoryWalkListing>
): Promise<void> {
  options.signal?.throwIfAborted()
  let entries: DirectoryWalkListing
  try {
    entries = readListing
      ? await readListing(dirPath, depth)
      : options.readDirectory
        ? await options.readDirectory(dirPath)
        : await wslGatedReaddir(dirPath, 'scan', options.signal)
  } catch (error) {
    options.signal?.throwIfAborted()
    // Propagate gate refusal so stalled distros are not reported as empty trees.
    const ignorable = depth > 0 ? isAbsentForUserError(error) : isMissingTranscriptPathError(error)
    if (error instanceof WslTranscriptFsError || (options.strictErrors && !ignorable)) {
      throw error
    }
    return
  }

  const count = isCachedDirectoryLayout(entries) ? entries.names.length : entries.length
  for (let i = 0; i < count; i += 1) {
    options.signal?.throwIfAborted()
    let name: string
    let isDir: boolean
    let isFile: boolean
    if (isCachedDirectoryLayout(entries)) {
      name = entries.names[i]!
      const kind = entries.kinds[i]
      isDir = kind === DIR_ENTRY_DIR
      isFile = kind === DIR_ENTRY_FILE
    } else {
      const entry = entries[i]!
      name = entry.name
      isDir = entry.isDirectory()
      isFile = entry.isFile()
    }
    if (isDir) {
      if (options.directoryPredicate?.(name, depth, dirPath) ?? true) {
        await walkSessionDirectory(join(dirPath, name), options, onFile, depth + 1, readListing)
      }
      continue
    }
    if (isFile && options.extensions.has(extname(name).toLowerCase())) {
      const fullPath = join(dirPath, name)
      if (options.filePredicate?.(fullPath) ?? true) {
        const observation = isCachedDirectoryLayout(entries)
          ? onFile(fullPath, entries, i)
          : onFile(fullPath)
        if (observation) {
          await observation
        }
      }
    }
  }
}
