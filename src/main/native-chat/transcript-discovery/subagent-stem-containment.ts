import type { Dirent } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { isWindowsTranscriptPath } from '../../../shared/agent-session/subagents/pi-family-subagent-transcript'
import { isWslUncPath } from '../../../shared/file-access/wsl-paths'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { isPathAbsentError } from '../../filesystem/local-file-io/filesystem-path-containment'
import { parseSshTranscriptPath } from '../transcript-filesystem/ssh-transcript-path'
import {
  readTranscriptSlice,
  wslGatedLstat,
  wslGatedReaddir,
  wslGatedStat
} from '../transcript-filesystem/wsl-transcript-fs-access'
import { wslTranscriptFsRefusal } from '../transcript-filesystem/wsl-transcript-fs-error'

export type SubagentFsProbeBudget = {
  remainingProbes: number
  remainingDirs: number
}

export type SubagentStemScope = {
  readonly parentDir: string
  readonly stemDir: string
  realStemDirPromise?: Promise<string | null>
  wslStemDirOkPromise?: Promise<boolean>
}

export function createSubagentStemScope(parentFilePath: string): SubagentStemScope | null {
  const stemDir = parentStemDir(parentFilePath)
  return stemDir
    ? { parentDir: pathModuleFor(parentFilePath).dirname(parentFilePath), stemDir }
    : null
}

export function consumeSubagentProbe(budget?: SubagentFsProbeBudget): boolean {
  if (!budget) {
    return true
  }
  if (budget.remainingProbes <= 0) {
    return false
  }
  budget.remainingProbes -= 1
  return true
}

export function joinUnderStem(base: string, ...segments: string[]): string {
  return pathModuleFor(base).join(base, ...segments)
}

function pathModuleFor(filePath: string): typeof posix | typeof win32 {
  return process.platform === 'win32' || isWslUncPath(filePath) || isWindowsTranscriptPath(filePath)
    ? win32
    : posix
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

export async function probeSubagentTranscriptFs<T>(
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

function usesLocalRealpathContainment(stemDir: string): boolean {
  return !isWslUncPath(stemDir) && !parseSshTranscriptPath(stemDir)
}

function resolveRealStemDir(
  scope: SubagentStemScope,
  signal?: AbortSignal
): Promise<string | null> {
  scope.realStemDirPromise ??= (async () => {
    const stemStats = await probeSubagentTranscriptFs(
      () => wslGatedLstat(scope.stemDir, 'exact', signal),
      signal
    )
    if (!stemStats || stemStats.isSymbolicLink() || !stemStats.isDirectory()) {
      return null
    }
    const [realParentDir, realStem] = await Promise.all([
      probeSubagentTranscriptFs(() => realpath(scope.parentDir), signal),
      probeSubagentTranscriptFs(() => realpath(scope.stemDir), signal)
    ])
    return realParentDir && realStem && isContainedInStemDir(realParentDir, realStem)
      ? realStem
      : null
  })()
  return scope.realStemDirPromise
}

function verifyWslStemDir(scope: SubagentStemScope, signal?: AbortSignal): Promise<boolean> {
  scope.wslStemDirOkPromise ??= probeSubagentTranscriptFs(
    () => wslGatedLstat(scope.stemDir, 'exact', signal),
    signal
  ).then((stats) => Boolean(stats && !stats.isSymbolicLink() && stats.isDirectory()))
  return scope.wslStemDirOkPromise
}

async function verifyLocalRealpathContained(
  scope: SubagentStemScope,
  candidate: string,
  allowStemRoot: boolean,
  signal?: AbortSignal
): Promise<string | null> {
  signal?.throwIfAborted()
  const realStem = await resolveRealStemDir(scope, signal)
  if (!realStem) {
    return null
  }
  if (allowStemRoot && candidate === scope.stemDir) {
    return realStem
  }
  const realCandidate = await probeSubagentTranscriptFs(() => realpath(candidate), signal)
  if (!realCandidate || !isContainedInStemDir(realStem, realCandidate)) {
    return null
  }
  return realCandidate
}

export async function existingContainedChildFile(
  scope: SubagentStemScope,
  parentDir: string,
  fileName: string,
  signal?: AbortSignal,
  budget?: SubagentFsProbeBudget
): Promise<string | null> {
  const candidate = joinUnderStem(parentDir, fileName)
  if (!isContainedInStemDir(scope.stemDir, candidate) || !consumeSubagentProbe(budget)) {
    return null
  }
  if (usesLocalRealpathContainment(scope.stemDir)) {
    const realCandidate = await verifyLocalRealpathContained(scope, candidate, false, signal)
    if (!realCandidate) {
      return null
    }
    const stats = await probeSubagentTranscriptFs(
      () => wslGatedStat(realCandidate, 'exact', signal),
      signal
    )
    return stats?.isFile() ? candidate : null
  }
  if (!(await verifyWslStemDir(scope, signal))) {
    return null
  }
  const stats = await probeSubagentTranscriptFs(
    () => wslGatedLstat(candidate, 'exact', signal),
    signal
  )
  return stats && !stats.isSymbolicLink() && stats.isFile() ? candidate : null
}

export async function readContainedSubagentDir(
  scope: SubagentStemScope,
  dirPath: string,
  signal?: AbortSignal,
  budget?: SubagentFsProbeBudget
): Promise<Dirent[] | null> {
  if (
    (dirPath !== scope.stemDir && !isContainedInStemDir(scope.stemDir, dirPath)) ||
    !consumeSubagentProbe(budget)
  ) {
    return null
  }
  if (usesLocalRealpathContainment(scope.stemDir)) {
    const realDir = await verifyLocalRealpathContained(
      scope,
      dirPath,
      dirPath === scope.stemDir,
      signal
    )
    return realDir
      ? probeSubagentTranscriptFs(() => wslGatedReaddir(realDir, 'exact', signal), signal)
      : null
  }
  if (!(await verifyWslStemDir(scope, signal))) {
    return null
  }
  if (dirPath !== scope.stemDir) {
    const dirStats = await probeSubagentTranscriptFs(
      () => wslGatedLstat(dirPath, 'exact', signal),
      signal
    )
    if (!dirStats || dirStats.isSymbolicLink() || !dirStats.isDirectory()) {
      return null
    }
  }
  return probeSubagentTranscriptFs(() => wslGatedReaddir(dirPath, 'exact', signal), signal)
}

const SESSION_HEADER_READ_BYTES = 64 * 1024

export async function readPiSessionHeaderId(
  filePath: string,
  budget: SubagentFsProbeBudget,
  signal?: AbortSignal
): Promise<string | null> {
  if (!consumeSubagentProbe(budget)) {
    return null
  }
  const head = await probeSubagentTranscriptFs(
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
