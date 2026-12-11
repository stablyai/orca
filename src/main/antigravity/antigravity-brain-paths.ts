// Brain directory resolution, safe conversation ID checks, and bounded incremental JSONL tailing.

import { open, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

const AGY_DEFAULT_APP_DATA_DIR = 'antigravity-cli'
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/
const MAX_TAIL_CHUNK_BYTES = 512 * 1024
const MAX_TAIL_BYTES_PER_TICK = 2 * 1024 * 1024
const MAX_REMAINDER_BYTES = 16 * 1024 * 1024

export const isMissingFsError = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'

export type FileTail = {
  offset: number
  mtimeMs: number
  size: number
  remainder: Buffer
}

export function readAntigravityGoFlag(
  args: readonly string[],
  names: readonly string[]
): string | undefined {
  let value: string | undefined
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    for (const name of names) {
      if (arg === name) {
        const next = args[index + 1]
        if (next !== undefined && !next.startsWith('-')) {
          value = next
        }
      } else if (arg.startsWith(`${name}=`)) {
        value = arg.slice(name.length + 1)
      }
    }
  }
  return value
}

/** Resolve the app-data folder that a launched `agy acp` process uses for conversations and logs. */
export function resolveAntigravityAppDataDir(
  launch: { args: readonly string[]; env: Readonly<Record<string, string>> },
  fallbackHome: string = homedir()
): string {
  const geminiDir =
    readAntigravityGoFlag(launch.args, [
      '--gemini-dir',
      '--gemini_dir',
      '-gemini-dir',
      '-gemini_dir'
    ]) ?? join(launch.env.HOME ?? launch.env.USERPROFILE ?? fallbackHome, '.gemini')
  const appDataDir =
    readAntigravityGoFlag(launch.args, [
      '--app-data-dir',
      '--app_data_dir',
      '-app-data-dir',
      '-app_data_dir'
    ]) ?? AGY_DEFAULT_APP_DATA_DIR
  // agy joins `--app-data-dir` beneath `--gemini-dir` with Go `filepath.Join` even when absolute.
  return join(geminiDir, appDataDir)
}

/** Resolve the `brain/` folder that a launched `agy acp` process writes conversations to. */
export function resolveAntigravityBrainDir(
  launch: { args: readonly string[]; env: Readonly<Record<string, string>> },
  fallbackHome: string = homedir()
): string {
  return join(resolveAntigravityAppDataDir(launch, fallbackHome), 'brain')
}

export function emptyFileTail(): FileTail {
  return { offset: 0, mtimeMs: 0, size: 0, remainder: Buffer.alloc(0) }
}

export async function seedFileTailAtEnd(filePath: string, tail: FileTail): Promise<void> {
  try {
    const st = await stat(filePath)
    if (st.isFile()) {
      tail.offset = st.size
      tail.mtimeMs = st.mtimeMs
      tail.size = st.size
      tail.remainder = Buffer.alloc(0)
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

export function antigravitySubagentsDirPath(brainDir: string, rootSessionId: string): string {
  return join(brainDir, rootSessionId, '.system_generated', 'subagents')
}

export function antigravitySubagentMetadataPath(
  brainDir: string,
  rootSessionId: string,
  childSessionId: string
): string {
  return join(antigravitySubagentsDirPath(brainDir, rootSessionId), `${childSessionId}.json`)
}

export function isSafeAntigravityConversationId(id: string): boolean {
  return CONVERSATION_ID.test(id)
}

export type FileTailReadStatus = 'observed' | 'missing' | 'unobserved'

export async function readAppendedLinesResult(
  filePath: string,
  tail: FileTail,
  maxBytesPerTick = MAX_TAIL_BYTES_PER_TICK,
  chunkBytes = MAX_TAIL_CHUNK_BYTES,
  includeLineOffsets = false
): Promise<{ lines: string[]; lineEndOffsets?: number[]; status: FileTailReadStatus }> {
  let st
  try {
    st = await stat(filePath)
  } catch (error) {
    return {
      lines: [],
      status: isMissingFsError(error) ? 'missing' : 'unobserved'
    }
  }
  if (!st.isFile()) {
    return { lines: [], status: 'unobserved' }
  }
  if (st.mtimeMs === tail.mtimeMs && st.size === tail.size && tail.offset >= st.size) {
    return { lines: [], status: 'observed' }
  }
  const truncated = st.size < tail.offset
  let cursor = truncated ? 0 : tail.offset
  let remainingToRead = Math.min(st.size - cursor, maxBytesPerTick)
  if (remainingToRead <= 0) {
    tail.offset = cursor
    tail.mtimeMs = st.mtimeMs
    tail.size = st.size
    if (truncated) {
      tail.remainder = Buffer.alloc(0)
    }
    return { lines: [], status: 'observed' }
  }
  const chunks: Buffer[] = []
  const handle = await open(filePath, 'r')
  try {
    while (remainingToRead > 0) {
      const size = Math.min(remainingToRead, chunkBytes)
      const buffer = Buffer.allocUnsafe(size)
      const { bytesRead } = await handle.read(buffer, 0, size, cursor)
      if (bytesRead <= 0) {
        break
      }
      cursor += bytesRead
      remainingToRead -= bytesRead
      chunks.push(bytesRead === size ? buffer : buffer.subarray(0, bytesRead))
    }
  } finally {
    await handle.close()
  }
  const baseRemainder = truncated ? Buffer.alloc(0) : tail.remainder
  tail.offset = cursor
  tail.mtimeMs = st.mtimeMs
  tail.size = st.size
  if (chunks.length === 0) {
    tail.remainder = baseRemainder
    return { lines: [], status: 'observed' }
  }
  const combined =
    baseRemainder.length > 0 ? Buffer.concat([baseRemainder, ...chunks]) : Buffer.concat(chunks)
  // Split on raw newline bytes (0x0a) before UTF-8 decoding so multibyte sequences stay intact.
  const lastNewline = combined.lastIndexOf(0x0a)
  if (lastNewline === -1) {
    tail.remainder = combined.length > MAX_REMAINDER_BYTES ? Buffer.alloc(0) : combined
    return { lines: [], status: 'observed' }
  }
  const trailing = combined.subarray(lastNewline + 1)
  tail.remainder = trailing.length > MAX_REMAINDER_BYTES ? Buffer.alloc(0) : Buffer.from(trailing)
  if (!includeLineOffsets) {
    const completeText = combined.subarray(0, lastNewline).toString('utf8')
    return {
      lines: completeText.split('\n').filter((line) => line.trim().length > 0),
      status: 'observed'
    }
  }
  const baseOffset = cursor - combined.length
  const lines: string[] = []
  const lineEndOffsets: number[] = []
  let lineStart = 0
  while (lineStart <= lastNewline) {
    const nl = combined.indexOf(0x0a, lineStart)
    if (nl === -1 || nl > lastNewline) {
      break
    }
    const line = combined.subarray(lineStart, nl).toString('utf8')
    if (line.trim().length > 0) {
      lines.push(line)
      lineEndOffsets.push(baseOffset + nl + 1)
    }
    lineStart = nl + 1
  }
  return { lines, lineEndOffsets, status: 'observed' }
}

export async function readAppendedLines(
  filePath: string,
  tail: FileTail,
  maxBytesPerTick = MAX_TAIL_BYTES_PER_TICK,
  chunkBytes = MAX_TAIL_CHUNK_BYTES
): Promise<string[]> {
  return (await readAppendedLinesResult(filePath, tail, maxBytesPerTick, chunkBytes)).lines
}
