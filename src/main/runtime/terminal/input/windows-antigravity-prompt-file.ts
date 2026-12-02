import { randomBytes } from 'node:crypto'
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildAgentPromptPasteBytes,
  getTerminalPasteIngestMs
} from '../../../../shared/agent-launch/startup/agent-prompt-injection'
import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import { wrapTerminalBracketedPasteText } from '../../../../shared/terminal/input/terminal-bracketed-paste-text'
import type { TerminalInputKind } from '../../../../shared/terminal/input/terminal-input-kind'
import { splitWorktreeIdForFilesystem } from '../../../../shared/worktree/id'
import type { RuntimePtyWorktreeRecord } from '../records/runtime-terminal-state-records'

/** Windows agy corrupts bracketed pastes past 4,096 UTF-16 code units; keep margin below it (#53937). */
export const WINDOWS_ANTIGRAVITY_PASTE_MAX_UTF16_UNITS = 4_000
export const WINDOWS_ANTIGRAVITY_PROMPT_DIR_NAME = 'orca-antigravity-prompts'
export const WINDOWS_ANTIGRAVITY_PROMPT_FILE_PREFIX = 'prompt-'
export const WINDOWS_ANTIGRAVITY_PROMPT_STALE_MS = 24 * 60 * 60 * 1000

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

let staleSweepStarted = false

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
  const directory = args.directory ?? join(tmpdir(), WINDOWS_ANTIGRAVITY_PROMPT_DIR_NAME)
  if (!staleSweepStarted && args.directory === undefined) {
    staleSweepStarted = true
    setTimeout(() => {
      void sweepStaleWindowsAntigravityPromptFiles({ directory })
    }, 0).unref?.()
  }
  await mkdir(directory, { recursive: true, mode: 0o700 })
  const filePath = join(
    directory,
    `${WINDOWS_ANTIGRAVITY_PROMPT_FILE_PREFIX}${Date.now()}-${randomBytes(6).toString('hex')}.md`
  )
  try {
    await writeFile(filePath, args.prompt, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    if (args.signal?.aborted) {
      await discardWindowsAntigravityPromptFile(filePath)
      throw new Error('request_aborted')
    }
  } catch (error) {
    await discardWindowsAntigravityPromptFile(filePath)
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

export async function discardWindowsAntigravityPromptFile(filePath: string): Promise<void> {
  await rm(filePath, { force: true }).catch(() => undefined)
}

export async function sweepStaleWindowsAntigravityPromptFiles(args?: {
  directory?: string
  now?: number
}): Promise<void> {
  const directory = args?.directory ?? join(tmpdir(), WINDOWS_ANTIGRAVITY_PROMPT_DIR_NAME)
  const now = args?.now ?? Date.now()
  let names: string[]
  try {
    names = await readdir(directory)
  } catch {
    return
  }
  await Promise.all(
    names.map(async (name) => {
      if (!name.startsWith(WINDOWS_ANTIGRAVITY_PROMPT_FILE_PREFIX) || !name.endsWith('.md')) {
        return
      }
      const filePath = join(directory, name)
      try {
        const info = await stat(filePath)
        if (now - info.mtimeMs > WINDOWS_ANTIGRAVITY_PROMPT_STALE_MS) {
          await rm(filePath, { force: true })
        }
      } catch {
        // Raced another cleanup pass.
      }
    })
  )
}
