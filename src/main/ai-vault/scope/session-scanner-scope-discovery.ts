import { createInterface } from 'node:readline'
import { extname, join } from 'node:path'
import {
  openTranscriptReadStream,
  wslGatedReaddir,
  wslGatedStat
} from '../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import type { createAiVaultScopeCwdMatcher } from '../../../shared/ai-vault/scanning/ai-vault-scope-cwd-match'
import type { CwdBucketLayout } from './session-cwd-bucket-layouts'
import type {
  AiVaultAgent,
  AiVaultScanIssue
} from '../../../shared/ai-vault/contracts/ai-vault-types'
import {
  parseWslUncPath,
  toWindowsWslUncPathSpellings
} from '../../../shared/file-access/wsl-paths'
import { throwIfAiVaultScanCancelled } from '../scan-lifecycle/ai-vault-scan-cancellation'
import {
  projectDirCwdCache,
  sampleTranscript,
  type SampleFile
} from './session-scanner-claude-project-cache'
import { yieldToEventLoop } from '../../../shared/concurrency/event-loop-yield'
import type { FileWithMtime } from '../session-scanner-types'
import { extractString } from '../../../shared/text/trimmed-string'
import { parseJsonObject } from '../parsing/session-json-object'
import { scanIssueTextFromError } from '../parsing/session-scan-issues'
import { isMissingTranscriptPathError } from '../discovery/session-path-absence'
import { noteAiVaultScanFileFound } from '../scan-lifecycle/ai-vault-scan-progress'

// Limit representative probing when a bucket contains transcripts without cwd records.
const REPRESENTATIVE_CWD_LINE_LIMIT = 200
const MIXED_CWD_PROBE_BYTES = 8 * 1024
const TRANSCRIPT_EXTENSIONS = new Set(['.jsonl'])

export type IssueSink = (issue: AiVaultScanIssue, error?: unknown) => void

export function resetProjectDirCwdCacheForTests(): void {
  projectDirCwdCache.clear()
}

// Report refusals (WSL, permissions) so an unreadable folder or transcript is not mistaken for an empty one.
export function recordRefusal(
  issues: IssueSink,
  path: string,
  error: unknown,
  agent: AiVaultAgent
): void {
  if (!isMissingTranscriptPathError(error)) {
    issues({ agent, path, ...scanIssueTextFromError(error) }, error)
  }
}

export async function cachedProjectDirCwd(
  projectDir: string,
  issues: IssueSink,
  agent: AiVaultAgent,
  signal?: AbortSignal
): Promise<string | null> {
  const cached = projectDirCwdCache.get(projectDir)
  if (cached) {
    for (const file of cached.files) {
      delete file.unreadable
    }
    return cached.cwd
  }
  const files = await newestTranscriptsInDir(projectDir, issues, agent, signal)
  for (const file of files) {
    const cwd = await readFirstCwd(file.path, issues, agent, signal)
    if (cwd === undefined) {
      // A failed representative already reported an issue. Retry it on the next scan.
      file.unreadable = true
      continue
    }
    file.cwd = cwd
    if (!cwd) {
      continue
    }
    projectDirCwdCache.set(projectDir, { cwd, files })
    return cwd
  }
  return null
}

export function cwdBucketScopePrefixes(
  layout: CwdBucketLayout,
  scopePaths: readonly string[]
): Set<string> {
  const prefixes = new Set<string>()
  for (const scopePath of scopePaths) {
    // Encoders add the NFC spelling; a cwd recorded in NFD names its bucket differently.
    for (const candidate of scopePathCandidates(scopePath).flatMap((path) => [
      path,
      path.normalize('NFD')
    ])) {
      for (const prefix of layout.encodeScopePrefixes(candidate)) {
        prefixes.add(prefix.toLowerCase())
      }
    }
  }
  return prefixes
}

// A WSL share has two UNC spellings, and a transcript may record either one.
function scopePathCandidates(scopePath: string): string[] {
  const wsl = parseWslUncPath(scopePath)
  if (!wsl) {
    return [scopePath]
  }
  return [scopePath, wsl.linuxPath, ...toWindowsWslUncPathSpellings(wsl.linuxPath, wsl.distro)]
}

export async function listProjectDirs(
  layout: CwdBucketLayout,
  rootDir: string,
  scopeProjectPrefixes: ReadonlySet<string>,
  issues: IssueSink,
  signal?: AbortSignal,
  listed?: () => void
): Promise<string[]> {
  let entries
  try {
    entries = await wslGatedReaddir(rootDir, 'scan', signal)
    throwIfAiVaultScanCancelled(signal)
    listed?.()
  } catch (err) {
    throwIfAiVaultScanCancelled(signal)
    recordRefusal(issues, rootDir, err, layout.agent)
    return []
  }
  // Case-folded: Windows cwds differ in case, and each bucket's cwd is still checked afterwards.
  return entries
    .filter(
      (entry) =>
        entry.isDirectory() && layout.isDirInScope(entry.name.toLowerCase(), scopeProjectPrefixes)
    )
    .map((entry) => join(rootDir, entry.name))
}

// Only probe the rest of the bounded sample before rejecting a bucket on one session's cwd.
export async function hasMixedProjectCwds(
  projectDir: string,
  issues: IssueSink,
  agent: AiVaultAgent,
  signal?: AbortSignal
): Promise<boolean> {
  const sample = projectDirCwdCache.get(projectDir)
  if (!sample) {
    return false
  }
  for (const file of sample.files) {
    if (!file.unreadable && file.cwd === undefined) {
      file.cwd = await readFirstCwd(file.path, issues, agent, signal, MIXED_CWD_PROBE_BYTES)
    }
    if (file.cwd && file.cwd !== sample.cwd) {
      return true
    }
  }
  return false
}

async function newestTranscriptsInDir(
  projectDir: string,
  issues: IssueSink,
  agent: AiVaultAgent,
  signal?: AbortSignal
): Promise<SampleFile[]> {
  let entries
  try {
    entries = await wslGatedReaddir(projectDir, 'scan', signal)
    throwIfAiVaultScanCancelled(signal)
  } catch (err) {
    throwIfAiVaultScanCancelled(signal)
    recordRefusal(issues, projectDir, err, agent)
    return []
  }
  const newest: SampleFile[] = []
  for (const [index, entry] of entries.entries()) {
    if (index % 256 === 0) {
      await yieldToEventLoop()
    }
    throwIfAiVaultScanCancelled(signal)
    if (!entry.isFile() || !TRANSCRIPT_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      continue
    }
    const path = join(projectDir, entry.name)
    try {
      const stat = await wslGatedStat(path, 'scan', signal)
      sampleTranscript(newest, { path, mtimeMs: stat.mtimeMs, sizeBytes: stat.size })
    } catch (err) {
      throwIfAiVaultScanCancelled(signal)
      recordRefusal(issues, path, err, agent)
    }
  }
  return newest.sort((left, right) => right.mtimeMs - left.mtimeMs)
}

async function readFirstCwd(
  filePath: string,
  issues: IssueSink,
  agent: AiVaultAgent,
  signal?: AbortSignal,
  byteLimit?: number
): Promise<string | null | undefined> {
  const end = byteLimit === undefined ? undefined : byteLimit - 1
  const input = openTranscriptReadStream(filePath, { encoding: 'utf-8', end }, 'scan', signal)
  const lines = createInterface({ input, crlfDelay: Infinity })
  let read = 0
  try {
    throwIfAiVaultScanCancelled(signal)
    for await (const line of lines) {
      throwIfAiVaultScanCancelled(signal)
      if (read++ >= REPRESENTATIVE_CWD_LINE_LIMIT) {
        break
      }
      const cwd = extractString(parseJsonObject(line)?.cwd)
      if (cwd) {
        return cwd
      }
    }
  } catch (err) {
    throwIfAiVaultScanCancelled(signal)
    recordRefusal(issues, filePath, err, agent)
    // A read failure can clear without the file changing. Only a successful probe can cache a miss.
    return undefined
  } finally {
    // readline.close() leaves its input open; destroy the stream after early exits and read failures.
    lines.close()
    input.destroy()
  }
  return null
}

export async function collectBucketFiles(args: {
  paths: readonly string[]
  agent: AiVaultAgent
  inScope?: ReturnType<typeof createAiVaultScopeCwdMatcher>
  issues: IssueSink
  collected: Map<string, FileWithMtime>
  onFileObserved?: (file: FileWithMtime) => void
  // Files whose first lines name no cwd go here, bounded on their own, instead of being dropped.
  unknown?: Map<string, FileWithMtime>
  limit: number
  excludedFilePaths: ReadonlySet<string>
  signal?: AbortSignal
}): Promise<void> {
  for (const [index, path] of args.paths.entries()) {
    if (index % 256 === 0) {
      await yieldToEventLoop()
    }
    throwIfAiVaultScanCancelled(args.signal)
    if (args.collected.has(path) || args.unknown?.has(path) || args.excludedFilePaths.has(path)) {
      continue
    }
    try {
      let collected = args.collected
      if (args.inScope) {
        const cwd = (await readFirstCwd(path, args.issues, args.agent, args.signal)) ?? null
        if (cwd === null && args.unknown) {
          collected = args.unknown
        } else if (!args.inScope(cwd, path)) {
          continue
        }
      }
      const fileStat = await wslGatedStat(path, 'scan', args.signal)
      throwIfAiVaultScanCancelled(args.signal)
      // Scope-only scans don't list cwd-bucket agents recursively, so their file count comes from here.
      noteAiVaultScanFileFound(args.signal, args.agent, {
        path,
        dev: fileStat.dev,
        ino: fileStat.ino
      })
      const file = {
        path,
        mtimeMs: fileStat.mtimeMs,
        modifiedAt: fileStat.mtime.toISOString(),
        sizeBytes: fileStat.size
      }
      addBoundedFile(collected, args.limit, file)
      args.onFileObserved?.(file)
    } catch (err) {
      throwIfAiVaultScanCancelled(args.signal)
      args.issues({ agent: args.agent, path, ...scanIssueTextFromError(err) })
    }
  }
}

export function addBoundedFile(
  collected: Map<string, FileWithMtime>,
  limit: number,
  file: FileWithMtime
): void {
  if (collected.size < limit) {
    collected.set(file.path, file)
    return
  }

  let oldest: FileWithMtime | null = null
  for (const candidate of collected.values()) {
    if (!oldest || candidate.mtimeMs < oldest.mtimeMs) {
      oldest = candidate
    }
  }
  if (oldest && file.mtimeMs > oldest.mtimeMs) {
    collected.delete(oldest.path)
    collected.set(file.path, file)
  }
}
