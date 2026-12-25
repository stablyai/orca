import { randomBytes } from 'node:crypto'
import { lstat, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import {
  buildAgentPromptPasteBytes,
  getTerminalPasteIngestMs
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { reportSecurePathHardening } from '../../../../shared/secure-storage/secure-path-hardening-report'
import { restrictWindowsDirectoryAsync } from '../../../../shared/secure-storage/secure-path-windows-acl'
import { createWindowsCredentialStage } from '../../../../shared/secure-storage/windows-credential-file-io'
import { loadWindowsSecurityAsync } from '../../../../shared/secure-storage/windows-security-addon'
import { wrapTerminalBracketedPasteText } from '../../../../shared/terminal/input/terminal-bracketed-paste-text'
import type { TerminalInputKind } from '../../../../shared/terminal/input/terminal-input-kind'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'
import {
  discardWindowsAntigravityPromptFile,
  resolveWindowsAntigravityPromptDirectories,
  scheduleWindowsAntigravityPromptSweep,
  sweepStaleWindowsAntigravityPromptFiles,
  WINDOWS_ANTIGRAVITY_PROMPT_DIR_NAME,
  WINDOWS_ANTIGRAVITY_PROMPT_FILE_PREFIX,
  WINDOWS_ANTIGRAVITY_PROMPT_STALE_MS
} from './windows-antigravity-prompt-file-tracker'

export {
  discardWindowsAntigravityPromptFile,
  sweepStaleWindowsAntigravityPromptFiles,
  WINDOWS_ANTIGRAVITY_PROMPT_DIR_NAME,
  WINDOWS_ANTIGRAVITY_PROMPT_FILE_PREFIX,
  WINDOWS_ANTIGRAVITY_PROMPT_STALE_MS
}

/** Windows agy corrupts bracketed pastes past 4,096 UTF-16 code units; keep margin below it (#53937). */
export const WINDOWS_ANTIGRAVITY_PASTE_MAX_UTF16_UNITS = 4_000

export type ResolvedTerminalAgentPromptWrite = {
  filePath: string | null
  prompt: string | undefined
  pastePayload: string
  pasteByteLength: number
  pasteIngestMs: number
}

type AntigravityPromptTargetPty = Pick<
  RuntimePtyWorktreeRecord,
  | 'connectionId'
  | 'isWsl'
  | 'wslDistro'
  | 'worktreeId'
  | 'foregroundAgent'
  | 'launchAgent'
  | 'launchCommandAgent'
>

let reportedMissingWindowsAcl = false

export function isWslTerminalPty(
  pty: Pick<RuntimePtyWorktreeRecord, 'isWsl' | 'wslDistro' | 'worktreeId'> | undefined
): boolean {
  if (!pty) {
    return false
  }
  if (pty.isWsl !== null) {
    return pty.isWsl
  }
  if (pty.wslDistro) {
    return true
  }
  const worktreePath = splitWorktreeIdForFilesystem(pty.worktreeId)?.worktreePath
  return Boolean(worktreePath && isWslUncPath(worktreePath))
}

export function shouldOffloadWindowsAntigravityPrompt(args: {
  platform: NodeJS.Platform
  pty: AntigravityPromptTargetPty | undefined
  pastePayload: string
  prompt: string | undefined
}): boolean {
  if (args.platform !== 'win32' || !args.pty || args.prompt === undefined) {
    return false
  }
  // Only native Windows agy on this host can read a local temp file; WSL runs Linux agy.
  if (args.pty.connectionId || isWslTerminalPty(args.pty)) {
    return false
  }
  const agent = args.pty.foregroundAgent ?? args.pty.launchAgent ?? args.pty.launchCommandAgent
  return (
    agent === 'antigravity' && args.pastePayload.length > WINDOWS_ANTIGRAVITY_PASTE_MAX_UTF16_UNITS
  )
}

export function buildWindowsAntigravityPromptFilePointer(filePath: string): string {
  return `The full prompt was saved to "${filePath}" because it exceeds Windows Antigravity's terminal paste limit. Read that entire file from start to finish first and follow all instructions in it.`
}

export async function prepareWindowsAntigravityPromptWrite(args: {
  platform: NodeJS.Platform
  pty: AntigravityPromptTargetPty | undefined
  pastePayload: string
  prompt: string | undefined
  inputKind: Exclude<TerminalInputKind, 'query-reply'>
  signal?: AbortSignal
  directory?: string
}): Promise<ResolvedTerminalAgentPromptWrite> {
  if (!shouldOffloadWindowsAntigravityPrompt(args) || args.prompt === undefined) {
    const pasteByteLength = Buffer.byteLength(args.pastePayload, 'utf8')
    return {
      filePath: null,
      prompt: args.prompt,
      pastePayload: args.pastePayload,
      pasteByteLength,
      pasteIngestMs: getTerminalPasteIngestMs(args.platform, pasteByteLength)
    }
  }
  if (args.signal?.aborted) {
    throw new Error('request_aborted')
  }
  const defaultDirs =
    args.directory === undefined ? resolveWindowsAntigravityPromptDirectories() : null
  const directory = args.directory ?? defaultDirs!.primary
  if (defaultDirs) {
    scheduleWindowsAntigravityPromptSweep({
      directories: defaultDirs.legacy
        ? [defaultDirs.primary, defaultDirs.legacy]
        : [defaultDirs.primary]
    })
  }
  const enforceWindowsAcl = await ensureWindowsPromptDirectory(directory)
  if (args.signal?.aborted) {
    throw new Error('request_aborted')
  }
  const filePath = join(
    directory,
    `${WINDOWS_ANTIGRAVITY_PROMPT_FILE_PREFIX}${Date.now()}-${randomBytes(6).toString('hex')}.md`
  )
  try {
    const restricted = await createWindowsCredentialStage(filePath, args.prompt, false, false)
    if (enforceWindowsAcl && !restricted) {
      throw new Error('windows_antigravity_prompt_file_acl_failed')
    }
    if (args.signal?.aborted) {
      throw new Error('request_aborted')
    }
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) {
      await discardWindowsAntigravityPromptFile(filePath)
    }
    throw error
  }
  const pointer = buildWindowsAntigravityPromptFilePointer(filePath)
  const pastePayload =
    args.inputKind === 'launch'
      ? wrapTerminalBracketedPasteText(pointer)
      : buildAgentPromptPasteBytes(pointer)
  const pasteByteLength = Buffer.byteLength(pastePayload, 'utf8')
  const pasteIngestMs = getTerminalPasteIngestMs(args.platform, pasteByteLength)
  return { filePath, prompt: pointer, pastePayload, pasteByteLength, pasteIngestMs }
}

async function ensureWindowsPromptDirectory(directory: string): Promise<boolean> {
  const existing = await lstat(directory).catch(() => null)
  if (existing && !existing.isDirectory()) {
    throw new Error('windows_antigravity_prompt_directory_not_directory')
  }
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const dirInfo = await lstat(directory)
  if (!dirInfo.isDirectory()) {
    throw new Error('windows_antigravity_prompt_directory_not_directory')
  }
  const security = await loadWindowsSecurityAsync()
  if ('error' in security) {
    if (process.platform === 'win32') {
      if (!reportedMissingWindowsAcl) {
        reportedMissingWindowsAcl = true
        reportSecurePathHardening(directory, 'addon', security.error)
      }
      throw new Error('windows_antigravity_prompt_acl_unavailable')
    }
    return false
  }
  if (!(await restrictWindowsDirectoryAsync(directory))) {
    throw new Error('windows_antigravity_prompt_directory_acl_failed')
  }
  return true
}
