import type { Dirent } from 'node:fs'
import { posix, win32 } from 'node:path'
import {
  isWslHookRelayConnectionId,
  WSL_HOOK_RELAY_CONNECTION_PREFIX
} from '../../../shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import {
  isSafeSubagentFileStem,
  normalizeSubagentTranscriptPath
} from '../../../shared/agent-session/subagents/pi-family-subagent-transcript'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { isPathAbsentError } from '../../filesystem/local-file-io/filesystem-path-containment'
import type { ResolveSessionFileOptions } from '../session-file-resolver'
import { parseSshTranscriptPath } from '../transcript-filesystem/ssh-transcript-path'
import {
  readTranscriptSlice,
  wslGatedReaddir,
  wslGatedStat
} from '../transcript-filesystem/wsl-transcript-fs-access'
import {
  wslTranscriptFsRefusal,
  type WslTranscriptFsError
} from '../transcript-filesystem/wsl-transcript-fs-error'
import {
  needsWslHostResolution,
  toHostReadableTranscriptPath
} from './host-readable-transcript-path'

const RUN_DIR_PATTERN = /^run-(\d+)$/
const MAX_SCANNED_AGENT_DIRS = 64
const MAX_SCANNED_SESSION_FILES = 128
const SESSION_HEADER_READ_BYTES = 64 * 1024

function throwIfUnavailable(unavailable: WslTranscriptFsError | undefined): null {
  if (unavailable) {
    throw unavailable
  }
  return null
}

export async function resolvePiFamilySubagentSessionFile(
  transcriptAgent: 'omp' | 'pi',
  subagent: { parentSessionId: string; subagentId: string },
  options: ResolveSessionFileOptions,
  resolveParentFile: (parentSessionId: string, wslTier: boolean) => Promise<string | null>,
  signal?: AbortSignal
): Promise<string | null> {
  signal?.throwIfAborted()
  if (!isSafeSubagentFileStem(subagent.subagentId)) {
    return null
  }
  let unavailable: WslTranscriptFsError | undefined
  const onRefusal = (error: unknown): null => {
    signal?.throwIfAborted()
    unavailable = wslTranscriptFsRefusal(error)
    return null
  }
  const hookPath = options.transcriptPath?.trim()
  const sshHook = hookPath ? parseSshTranscriptPath(hookPath) : null
  if (sshHook && hookPath) {
    return normalizeSubagentTranscriptPath(sshHook.remotePath) ? hookPath : null
  }
  const jsonlHookPath = normalizeSubagentTranscriptPath(hookPath)
  if (jsonlHookPath) {
    const direct = await toHostReadableTranscriptPath(jsonlHookPath, {
      signal,
      wslDistro: options.wslDistro
    }).catch(onRefusal)
    if (direct) {
      return direct
    }
  }
  if (hookPath && needsWslHostResolution(hookPath)) {
    return throwIfUnavailable(unavailable)
  }
  const parentFilePath = await resolveParentTranscriptFile(
    subagent.parentSessionId,
    options,
    !jsonlHookPath,
    resolveParentFile,
    onRefusal,
    signal
  ).catch(onRefusal)
  const stemDir = parentFilePath ? parentStemDir(parentFilePath) : null
  if (!stemDir) {
    return throwIfUnavailable(unavailable)
  }
  const resolved =
    transcriptAgent === 'omp'
      ? await existingChildFile(stemDir, stemDir, `${subagent.subagentId}.jsonl`, signal)
      : await resolvePiSubagentInStemDir(stemDir, subagent.subagentId, signal)
  return resolved ?? throwIfUnavailable(unavailable)
}

async function resolveParentTranscriptFile(
  parentSessionId: string,
  options: ResolveSessionFileOptions,
  wslTier: boolean,
  resolveParentFile: (parentSessionId: string, wslTier: boolean) => Promise<string | null>,
  onRefusal: (error: unknown) => null,
  signal?: AbortSignal
): Promise<string | null> {
  const attested = options.wslDistro?.trim()
  for (const row of agentHookServer.getProviderSessionSourceRowsForSessionId(parentSessionId)) {
    const rawPath = row.providerSession?.transcriptPath?.trim()
    if (
      row.providerSession?.id !== parentSessionId ||
      !rawPath ||
      (row.connectionId && !isWslHookRelayConnectionId(row.connectionId))
    ) {
      continue
    }
    const relay = row.connectionId?.slice(WSL_HOOK_RELAY_CONNECTION_PREFIX.length) || undefined
    if (attested && relay && relay.toLowerCase() !== attested.toLowerCase()) {
      continue
    }
    const hostPath = await toHostReadableTranscriptPath(rawPath, {
      signal,
      wslDistro: attested || relay
    }).catch(onRefusal)
    if (hostPath) {
      return hostPath
    }
  }
  return attested ? null : resolveParentFile(parentSessionId, wslTier)
}

async function resolvePiSubagentInStemDir(
  stemDir: string,
  subagentId: string,
  signal?: AbortSignal
): Promise<string | null> {
  const directDir = joinUnder(stemDir, subagentId)
  const directEntries = await readContainedDir(stemDir, directDir, signal)
  const directHit = directEntries
    ? ((await findNewestRunTranscript(stemDir, directDir, directEntries, signal)) ??
      (await existingChildFile(stemDir, directDir, 'session.jsonl', signal)))
    : null
  if (directHit) {
    return directHit
  }
  const flatJsonl = await existingChildFile(stemDir, stemDir, `${subagentId}.jsonl`, signal)
  if (flatJsonl) {
    return flatJsonl
  }

  const stemEntries = await readContainedDir(stemDir, stemDir, signal)
  let scannedDirs = 0
  let scannedFiles = 0
  for (const entry of stemEntries ?? []) {
    if (scannedDirs >= MAX_SCANNED_AGENT_DIRS || scannedFiles >= MAX_SCANNED_SESSION_FILES) {
      break
    }
    if (!entry.isDirectory() || entry.name === subagentId || !isSafeSubagentFileStem(entry.name)) {
      continue
    }
    scannedDirs += 1
    const agentDir = joinUnder(stemDir, entry.name)
    const agentEntries = await readContainedDir(stemDir, agentDir, signal)
    for (const runDirName of sortedRunDirectories(agentEntries ?? [])) {
      if (scannedFiles >= MAX_SCANNED_SESSION_FILES) {
        break
      }
      const candidate = await existingChildFile(
        stemDir,
        joinUnder(agentDir, runDirName),
        'session.jsonl',
        signal
      )
      if (candidate) {
        scannedFiles += 1
        if ((await readPiSessionHeaderId(candidate, signal)) === subagentId) {
          return candidate
        }
      }
    }
  }
  return null
}

async function findNewestRunTranscript(
  stemDir: string,
  parentDir: string,
  entries: readonly Dirent[],
  signal?: AbortSignal
): Promise<string | null> {
  for (const runDirName of sortedRunDirectories(entries)) {
    const runDir = joinUnder(parentDir, runDirName)
    const sessionFile = await existingChildFile(stemDir, runDir, 'session.jsonl', signal)
    if (sessionFile) {
      return sessionFile
    }
    const jsonlNames = ((await readContainedDir(stemDir, runDir, signal)) ?? [])
      .flatMap((e) =>
        e.isFile() && isSafeSubagentFileStem(e.name) && e.name.toLowerCase().endsWith('.jsonl')
          ? [e.name]
          : []
      )
      .sort((left, right) => right.localeCompare(left))
    for (const fileName of jsonlNames) {
      const candidate = await existingChildFile(stemDir, runDir, fileName, signal)
      if (candidate) {
        return candidate
      }
    }
  }
  return null
}

function sortedRunDirectories(entries: readonly Dirent[]): string[] {
  return entries
    .flatMap((entry) => {
      const match =
        entry.isDirectory() && isSafeSubagentFileStem(entry.name)
          ? RUN_DIR_PATTERN.exec(entry.name)
          : null
      const runNumber = match ? Number(match[1]) : Number.NaN
      return Number.isSafeInteger(runNumber) ? [{ name: entry.name, runNumber }] : []
    })
    .sort((left, right) => right.runNumber - left.runNumber)
    .map((run) => run.name)
}

async function readPiSessionHeaderId(
  filePath: string,
  signal?: AbortSignal
): Promise<string | null> {
  const head = await probeTranscriptFs(
    () => readTranscriptSlice(filePath, 0, SESSION_HEADER_READ_BYTES, 'exact', signal),
    signal
  )
  const text = head?.toString('utf8') ?? ''
  const newlineIndex = text.indexOf('\n')
  if (newlineIndex === -1) {
    return null
  }
  const rawLine = text.slice(0, newlineIndex)
  const record = parseJsonObject(rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine)
  return record?.type === 'session' && typeof record.id === 'string' && record.id.length > 0
    ? record.id
    : null
}

function pathModuleFor(filePath: string): typeof posix | typeof win32 {
  return process.platform === 'win32' ||
    isWslUncPath(filePath) ||
    /^[A-Za-z]:[\\/]/.test(filePath) ||
    filePath.startsWith('\\\\')
    ? win32
    : posix
}

function joinUnder(base: string, ...segments: string[]): string {
  return pathModuleFor(base).join(base, ...segments)
}

function parentStemDir(parentFilePath: string): string | null {
  const pathOps = pathModuleFor(parentFilePath)
  const ext = pathOps.extname(parentFilePath)
  const stem = ext.toLowerCase() === '.jsonl' ? pathOps.basename(parentFilePath, ext) : ''
  return !stem || stem === '.' || stem === '..'
    ? null
    : pathOps.join(pathOps.dirname(parentFilePath), stem)
}

function isContainedInStemDir(stemDir: string, candidate: string): boolean {
  const pathOps = pathModuleFor(stemDir)
  const base = pathOps.resolve(stemDir)
  const target = pathOps.resolve(candidate)
  const rel = target === base ? '' : pathOps.relative(base, target)
  return (
    rel !== '' && rel !== '..' && !rel.startsWith(`..${pathOps.sep}`) && !pathOps.isAbsolute(rel)
  )
}

async function probeTranscriptFs<T>(
  task: () => Promise<T>,
  signal?: AbortSignal
): Promise<T | null> {
  try {
    return await task()
  } catch (error) {
    signal?.throwIfAborted()
    if (isPathAbsentError(error)) {
      return null
    }
    throw wslTranscriptFsRefusal(error)
  }
}

async function existingChildFile(
  stemDir: string,
  parentDir: string,
  fileName: string,
  signal?: AbortSignal
): Promise<string | null> {
  const candidate = joinUnder(parentDir, fileName)
  if (!isContainedInStemDir(stemDir, candidate)) {
    return null
  }
  const stats = await probeTranscriptFs(() => wslGatedStat(candidate, 'exact', signal), signal)
  return stats?.isFile() ? candidate : null
}

function readContainedDir(
  stemDir: string,
  dirPath: string,
  signal?: AbortSignal
): Promise<Dirent[] | null> {
  return dirPath !== stemDir && !isContainedInStemDir(stemDir, dirPath)
    ? Promise.resolve(null)
    : probeTranscriptFs(() => wslGatedReaddir(dirPath, 'exact', signal), signal)
}
