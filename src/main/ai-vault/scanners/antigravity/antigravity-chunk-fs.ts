import type { Dirent, Stats } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import type { AiVaultScanIssue } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import {
  wslGatedLstat,
  wslGatedReaddir
} from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-access'
import { WslTranscriptFsError } from '../../../native-chat/transcript-filesystem/wsl-transcript-fs-error'
import { isMissingTranscriptPathError } from '../../discovery/session-path-absence'
import { noteTranscriptSourceFailure } from '../../parsing/session-scanner-jsonl-reader'
import { recordSessionScanIssue, scanIssueTextFromError } from '../../parsing/session-scan-issues'
import { throwIfAiVaultScanCancelled } from '../../scan-lifecycle/ai-vault-scan-cancellation'
import {
  compareAntigravityChunkFileNames,
  isAntigravityChunkFileName
} from './session-scanner-antigravity-paths'

export type LstatKindResult = {
  stat: Stats | null
  missing: boolean
  wslFailed: boolean
}

export async function isRegularAntigravityChunkFile(
  chunkPath: string,
  signal?: AbortSignal
): Promise<boolean> {
  try {
    return (await wslGatedLstat(chunkPath, 'scan', signal)).isFile()
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    noteTranscriptSourceFailure(error)
    throw error
  }
}

/** Reject symlinked directories inside `brain/` or symlinked anchor files; returns null when rejected. */
export async function listAntigravityChunkPaths(
  anchorPath: string,
  signal?: AbortSignal
): Promise<string[] | null> {
  const seriesDir = dirname(anchorPath)
  const chunksDir = dirname(seriesDir)
  const logsDir = dirname(chunksDir)
  const systemDir = dirname(logsDir)
  const conversationDir = dirname(systemDir)
  let entries: Dirent[]
  try {
    // Check each directory under brain/ via lstat before reading (allows symlinked ~/.gemini roots).
    for (const dir of [conversationDir, systemDir, logsDir, chunksDir, seriesDir]) {
      throwIfAiVaultScanCancelled(signal)
      const dirStat = await wslGatedLstat(dir, 'scan', signal)
      if (!dirStat.isDirectory()) {
        return null
      }
    }
    entries = await wslGatedReaddir(seriesDir, 'scan', signal)
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    noteTranscriptSourceFailure(error)
    throw error
  }
  const names = entries
    .filter((entry) => entry.isFile() && isAntigravityChunkFileName(entry.name))
    .map((entry) => entry.name)
    .sort(compareAntigravityChunkFileNames)
  const anchorName = basename(anchorPath)
  if (!names.includes(anchorName)) {
    if (entries.some((entry) => entry.name === anchorName)) {
      return null
    }
    // Let the subsequent stream open raise the real ENOENT source failure.
    return [anchorPath]
  }
  return names.map((name) => join(seriesDir, name))
}

export async function lstatRealDirectory(
  dirPath: string,
  issues: AiVaultScanIssue[],
  signal?: AbortSignal
): Promise<LstatKindResult> {
  return lstatExpectedKind(dirPath, (stat) => stat.isDirectory(), issues, signal)
}

export async function lstatRegularChunkFile(
  filePath: string,
  issues: AiVaultScanIssue[],
  signal?: AbortSignal
): Promise<LstatKindResult> {
  return lstatExpectedKind(filePath, (stat) => stat.isFile(), issues, signal)
}

async function lstatExpectedKind(
  targetPath: string,
  matches: (stat: Stats) => boolean,
  issues: AiVaultScanIssue[],
  signal?: AbortSignal
): Promise<LstatKindResult> {
  try {
    const stat = await wslGatedLstat(targetPath, 'scan', signal)
    return matches(stat)
      ? { stat, missing: false, wslFailed: false }
      : { stat: null, missing: true, wslFailed: false }
  } catch (error) {
    throwIfAiVaultScanCancelled(signal)
    if (error instanceof WslTranscriptFsError) {
      recordSessionScanIssue(issues, {
        agent: 'antigravity',
        path: targetPath,
        ...scanIssueTextFromError(error)
      })
      return { stat: null, missing: false, wslFailed: true }
    }
    return { stat: null, missing: isMissingTranscriptPathError(error), wslFailed: false }
  }
}
