// Bounded, stat-cached reader for Antigravity's .system_generated/subagents/<id>.json metadata.

import { open, readdir, stat } from 'node:fs/promises'
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  antigravitySubagentMetadataPath,
  antigravitySubagentsDirPath,
  antigravityTranscriptPath,
  emptyFileTail,
  isSafeAntigravityConversationId,
  seedFileTailAtEnd,
  type FileTail
} from '../transcripts/antigravity-brain-paths'
import {
  classifyReadAgainstCache,
  isStatCleanUnchanged,
  type CachedFileStat
} from '../transcripts/antigravity-racy-stat'
import { isFileMissing } from '../../../shared/errors/errno-code'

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

export type SubagentKilledStat = CachedFileStat & { killed: boolean }

export type SubagentMetadataRead =
  | { kind: 'missing' | 'error' }
  | { kind: 'unchanged'; stat?: CachedFileStat }
  | { kind: 'invalid'; stat: CachedFileStat }
  | {
      kind: 'parsed'
      stat: CachedFileStat
      role?: string
      typeName?: string
      state?: string
    }

async function readBoundedUtf8(
  filePath: string,
  maxBytes: number
): Promise<{ kind: 'ok'; text: string } | { kind: 'oversized' | 'missing' | 'error' }> {
  let handle
  try {
    handle = await open(filePath, 'r')
  } catch (error) {
    return { kind: isFileMissing(error) ? 'missing' : 'error' }
  }
  try {
    const buf = Buffer.allocUnsafe(maxBytes + 1)
    let offset = 0
    while (offset < buf.length) {
      const { bytesRead } = await handle.read(buf, offset, buf.length - offset, offset)
      if (bytesRead <= 0) {
        break
      }
      offset += bytesRead
    }
    return offset > maxBytes
      ? { kind: 'oversized' }
      : { kind: 'ok', text: buf.subarray(0, offset).toString('utf8') }
  } catch (error) {
    return { kind: isFileMissing(error) ? 'missing' : 'error' }
  } finally {
    await handle.close()
  }
}

export async function readAntigravitySubagentMetadata(
  brainDir: string,
  rootSessionId: string,
  childSessionId: string,
  prevStat?: CachedFileStat
): Promise<SubagentMetadataRead> {
  if (
    !isSafeAntigravityConversationId(rootSessionId) ||
    !isSafeAntigravityConversationId(childSessionId)
  ) {
    return { kind: 'missing' }
  }
  const metaPath = antigravitySubagentMetadataPath(brainDir, rootSessionId, childSessionId)
  const statStartedAt = Date.now()
  let st
  try {
    st = await stat(metaPath)
  } catch (error) {
    return { kind: isFileMissing(error) ? 'missing' : 'error' }
  }
  if (!st.isFile()) {
    return { kind: 'missing' }
  }
  const fileStat = { mtimeMs: st.mtimeMs, size: st.size }
  if (isStatCleanUnchanged(fileStat, prevStat)) {
    return { kind: 'unchanged' }
  }
  if (fileStat.size > MAX_SUBAGENT_META_BYTES) {
    return { kind: 'invalid', stat: fileStat }
  }
  const read = await readBoundedUtf8(metaPath, MAX_SUBAGENT_META_BYTES)
  if (read.kind === 'oversized') {
    return { kind: 'invalid', stat: fileStat }
  }
  if (read.kind !== 'ok') {
    return { kind: read.kind }
  }
  const cacheCheck = classifyReadAgainstCache(fileStat, prevStat, read.text, statStartedAt)
  if (cacheCheck.kind === 'unchanged') {
    return cacheCheck
  }
  try {
    const parsed = subagentMetadataSchema.safeParse(JSON.parse(read.text)).data
    return parsed
      ? { kind: 'parsed', stat: cacheCheck.stat, ...parsed.subagentDescriptor, state: parsed.state }
      : { kind: 'invalid', stat: cacheCheck.stat }
  } catch {
    return { kind: 'invalid', stat: cacheCheck.stat }
  }
}

export async function readAntigravitySubagentLabel(
  brainDir: string,
  rootSessionId: string,
  childSessionId: string
): Promise<string | null> {
  const meta = await readAntigravitySubagentMetadata(brainDir, rootSessionId, childSessionId)
  if (meta.kind !== 'parsed') {
    return null
  }
  return meta.role?.trim() || meta.typeName?.trim() || null
}

/** Antigravity writes SUBAGENT_STATE_KILLED here on manage_subagents kill, without touching members.json. */
export async function readAntigravitySubagentKilled(
  brainDir: string,
  rootSessionId: string,
  childSessionId: string,
  cached?: SubagentKilledStat
): Promise<{ killed: boolean; stat?: SubagentKilledStat; retryable?: boolean }> {
  const meta = await readAntigravitySubagentMetadata(
    brainDir,
    rootSessionId,
    childSessionId,
    cached
  )
  if (meta.kind === 'unchanged' && cached) {
    return {
      killed: cached.killed,
      stat: meta.stat ? { ...meta.stat, killed: cached.killed } : cached
    }
  }
  if (meta.kind === 'error') {
    return { killed: false, stat: cached, retryable: true }
  }
  if (meta.kind === 'invalid') {
    return { killed: false, stat: { ...meta.stat, killed: false } }
  }
  if (meta.kind !== 'parsed') {
    return { killed: false }
  }
  const killed = meta.state?.trim().toUpperCase() === 'SUBAGENT_STATE_KILLED'
  return { killed, stat: { ...meta.stat, killed } }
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
  const dir = antigravitySubagentsDirPath(brainDir, rootSessionId)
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
