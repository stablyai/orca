// Brain directory resolution, safe conversation ID checks, and bounded incremental JSONL tailing.

import { open, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const AGY_DEFAULT_APP_DATA_DIR = 'antigravity-cli'
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/
const MAX_TAIL_CHUNK_BYTES = 512 * 1024
const MAX_TAIL_BYTES_PER_TICK = 2 * 1024 * 1024

export type FileTail = {
  offset: number
  mtimeMs: number
  size: number
  remainder: string
}

function readGoFlag(args: readonly string[], names: readonly string[]): string | undefined {
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    for (const name of names) {
      if (arg === name) {
        const next = args[index + 1]
        if (next !== undefined && !next.startsWith('-')) {
          return next
        }
      } else if (arg.startsWith(`${name}=`)) {
        return arg.slice(name.length + 1)
      }
    }
  }
  return undefined
}

/** Resolve the `brain/` folder that a launched `agy acp` process writes conversations to. */
export function resolveAntigravityBrainDir(
  launch: { args: readonly string[]; env: Readonly<Record<string, string>> },
  fallbackHome: string = homedir()
): string {
  const geminiDir =
    readGoFlag(launch.args, ['--gemini-dir', '--gemini_dir', '-gemini-dir', '-gemini_dir']) ??
    launch.env.GEMINI_HOME ??
    join(launch.env.HOME ?? launch.env.USERPROFILE ?? fallbackHome, '.gemini')
  const appDataDir =
    readGoFlag(launch.args, [
      '--app-data-dir',
      '--app_data_dir',
      '-app-data-dir',
      '-app_data_dir'
    ]) ?? AGY_DEFAULT_APP_DATA_DIR
  return join(geminiDir, appDataDir, 'brain')
}

export function emptyFileTail(): FileTail {
  return { offset: 0, mtimeMs: 0, size: 0, remainder: '' }
}

export async function seedFileTailAtEnd(filePath: string, tail: FileTail): Promise<void> {
  try {
    const st = await stat(filePath)
    if (st.isFile()) {
      tail.offset = st.size
      tail.mtimeMs = st.mtimeMs
      tail.size = st.size
    }
  } catch {
    // New sessions have no transcript file yet.
  }
}

export function antigravityTranscriptPath(brainDir: string, conversationId: string): string {
  return join(brainDir, conversationId, '.system_generated', 'logs', 'transcript.jsonl')
}

export function antigravitySwarmMembersPath(brainDir: string, conversationId: string): string {
  return join(brainDir, conversationId, '.system_generated', 'swarm', 'members.json')
}

export function isSafeAntigravityConversationId(id: string): boolean {
  return CONVERSATION_ID.test(id)
}

export async function readAppendedLines(filePath: string, tail: FileTail): Promise<string[]> {
  let st
  try {
    st = await stat(filePath)
  } catch {
    return []
  }
  if (!st.isFile() || (st.mtimeMs === tail.mtimeMs && st.size === tail.size)) {
    return []
  }
  if (st.size < tail.offset) {
    tail.offset = 0
    tail.remainder = ''
  }
  let remainingToRead = Math.min(st.size - tail.offset, MAX_TAIL_BYTES_PER_TICK)
  if (remainingToRead <= 0) {
    tail.mtimeMs = st.mtimeMs
    tail.size = st.size
    return []
  }
  let chunkText = ''
  const handle = await open(filePath, 'r')
  try {
    while (remainingToRead > 0) {
      const size = Math.min(remainingToRead, MAX_TAIL_CHUNK_BYTES)
      const buffer = Buffer.allocUnsafe(size)
      const { bytesRead } = await handle.read(buffer, 0, size, tail.offset)
      if (bytesRead <= 0) {
        break
      }
      tail.offset += bytesRead
      remainingToRead -= bytesRead
      chunkText += buffer.subarray(0, bytesRead).toString('utf8')
    }
  } finally {
    await handle.close()
  }
  tail.mtimeMs = st.mtimeMs
  tail.size = st.size
  if (!chunkText) {
    return []
  }
  const parts = (tail.remainder + chunkText).split('\n')
  tail.remainder = parts.pop() ?? ''
  return parts.filter((line) => line.trim().length > 0)
}
