// Brain directory resolution, safe conversation ID checks, and bounded incremental JSONL tailing.

import { open, readdir, readFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

const AGY_DEFAULT_APP_DATA_DIR = 'antigravity-cli'
const CONVERSATION_ID = /^[A-Za-z0-9][A-Za-z0-9-]{0,127}$/
const MAX_TAIL_CHUNK_BYTES = 512 * 1024
const MAX_TAIL_BYTES_PER_TICK = 2 * 1024 * 1024
const MAX_REMAINDER_BYTES = 2 * 1024 * 1024
const MAX_SUBAGENT_META_BYTES = 16 * 1024

const subagentMetadataSchema = lazyZodSchema(() =>
  z.looseObject({
    subagentDescriptor: z
      .looseObject({
        role: z.string().optional(),
        typeName: z.string().optional()
      })
      .optional(),
    state: z.string().optional()
  })
)

export type FileTail = {
  offset: number
  mtimeMs: number
  size: number
  remainder: Buffer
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
  return isAbsolute(appDataDir) ? join(appDataDir, 'brain') : join(geminiDir, appDataDir, 'brain')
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

export function antigravitySubagentMetadataPath(
  brainDir: string,
  rootSessionId: string,
  childSessionId: string
): string {
  return join(brainDir, rootSessionId, '.system_generated', 'subagents', `${childSessionId}.json`)
}

async function readAntigravitySubagentMetadata(
  brainDir: string,
  rootSessionId: string,
  childSessionId: string
): Promise<{ role?: string; typeName?: string; state?: string } | null> {
  if (
    !isSafeAntigravityConversationId(rootSessionId) ||
    !isSafeAntigravityConversationId(childSessionId)
  ) {
    return null
  }
  const metaPath = antigravitySubagentMetadataPath(brainDir, rootSessionId, childSessionId)
  try {
    const st = await stat(metaPath)
    if (!st.isFile() || st.size > MAX_SUBAGENT_META_BYTES) {
      return null
    }
    const raw: unknown = JSON.parse(await readFile(metaPath, 'utf8'))
    const parsed = subagentMetadataSchema.safeParse(raw).data
    return parsed ? { ...parsed.subagentDescriptor, state: parsed.state } : null
  } catch {
    return null
  }
}

export async function readAntigravitySubagentLabel(
  brainDir: string,
  rootSessionId: string,
  childSessionId: string
): Promise<string | null> {
  const meta = await readAntigravitySubagentMetadata(brainDir, rootSessionId, childSessionId)
  const role = meta?.role?.trim()
  if (role) {
    return role
  }
  const typeName = meta?.typeName?.trim()
  return typeName || null
}

/** Antigravity writes SUBAGENT_STATE_KILLED here on manage_subagents kill, without touching members.json. */
export async function readAntigravitySubagentKilled(
  brainDir: string,
  rootSessionId: string,
  childSessionId: string
): Promise<boolean> {
  const meta = await readAntigravitySubagentMetadata(brainDir, rootSessionId, childSessionId)
  return meta?.state?.trim().toUpperCase() === 'SUBAGENT_STATE_KILLED'
}

export async function readSubagentWakeSnapshot(
  brainDir: string,
  rootSessionId: string,
  childSessionId: string
): Promise<{ id: string; label: string; tail: FileTail } | null> {
  if (
    !isSafeAntigravityConversationId(rootSessionId) ||
    !isSafeAntigravityConversationId(childSessionId) ||
    childSessionId === rootSessionId
  ) {
    return null
  }
  const transcriptPath = antigravityTranscriptPath(brainDir, childSessionId)
  try {
    const st = await stat(transcriptPath)
    if (!st.isFile()) {
      return null
    }
  } catch {
    return null
  }
  const tail = emptyFileTail()
  await seedFileTailAtEnd(transcriptPath, tail)
  const label =
    (await readAntigravitySubagentLabel(brainDir, rootSessionId, childSessionId)) ?? 'Subagent'
  return { id: childSessionId, label, tail }
}

export async function readExistingSubagentSnapshots(
  brainDir: string,
  rootSessionId: string,
  maxCount = 256
): Promise<{ id: string; label: string; tail: FileTail }[]> {
  if (!isSafeAntigravityConversationId(rootSessionId)) {
    return []
  }
  const dir = join(brainDir, rootSessionId, '.system_generated', 'subagents')
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return []
  }
  const results: { id: string; label: string; tail: FileTail }[] = []
  for (const name of entries) {
    if (results.length >= maxCount || !name.endsWith('.json')) {
      continue
    }
    const id = name.slice(0, -5)
    if (!isSafeAntigravityConversationId(id) || id === rootSessionId) {
      continue
    }
    const tail = emptyFileTail()
    await seedFileTailAtEnd(antigravityTranscriptPath(brainDir, id), tail)
    const label = (await readAntigravitySubagentLabel(brainDir, rootSessionId, id)) ?? 'Subagent'
    results.push({ id, label, tail })
  }
  return results
}

export function isSafeAntigravityConversationId(id: string): boolean {
  return CONVERSATION_ID.test(id)
}

export type FileTailReadStatus = 'observed' | 'missing' | 'unobserved'

export async function readAppendedLinesResult(
  filePath: string,
  tail: FileTail,
  maxBytesPerTick = MAX_TAIL_BYTES_PER_TICK,
  chunkBytes = MAX_TAIL_CHUNK_BYTES
): Promise<{ lines: string[]; status: FileTailReadStatus }> {
  let st
  try {
    st = await stat(filePath)
  } catch (error) {
    const missing =
      typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
    return { lines: [], status: missing ? 'missing' : 'unobserved' }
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
  const completeText = combined.subarray(0, lastNewline).toString('utf8')
  const trailing = combined.subarray(lastNewline + 1)
  tail.remainder = trailing.length > MAX_REMAINDER_BYTES ? Buffer.alloc(0) : Buffer.from(trailing)
  return {
    lines: completeText.split('\n').filter((line) => line.trim().length > 0),
    status: 'observed'
  }
}

export async function readAppendedLines(
  filePath: string,
  tail: FileTail,
  maxBytesPerTick = MAX_TAIL_BYTES_PER_TICK,
  chunkBytes = MAX_TAIL_CHUNK_BYTES
): Promise<string[]> {
  return (await readAppendedLinesResult(filePath, tail, maxBytesPerTick, chunkBytes)).lines
}
