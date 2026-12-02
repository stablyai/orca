import { randomUUID } from 'node:crypto'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { AgentConversationCopyError } from '../../native-chat/conversation-adoption/agent-conversation-copy-error'

export const CURRENT_PI_SESSION_VERSION = 3

export type PiSessionHeader = {
  type: 'session'
  version: number
  id: string
  timestamp: string
  cwd: string
  parentSession?: string
}

export type PiSessionTreeEntry = Record<string, unknown> & {
  type: string
  id: string
  parentId: string | null
  timestamp?: string
}

export type ParsedPiSessionTranscript = {
  header: PiSessionHeader
  entriesById: Map<string, PiSessionTreeEntry>
  activeLeafId: string | null
  labelsById: Map<string, string>
  labelTimestampsById: Map<string, string>
  v1FileIndexToId?: Map<string, string>
}

export function generatePiShortId(usedIds: Set<string>): string {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const id = randomUUID().slice(0, 8)
    if (!usedIds.has(id)) {
      usedIds.add(id)
      return id
    }
  }
  const fallback = randomUUID()
  usedIds.add(fallback)
  return fallback
}

function normalizeEntriesToV3(records: Record<string, unknown>[]): {
  header: PiSessionHeader
  entries: PiSessionTreeEntry[]
  v1FileIndexToId?: Map<string, string>
} {
  const rawHeader = records.find((record) => record.type === 'session')
  if (
    !rawHeader ||
    typeof rawHeader.id !== 'string' ||
    !rawHeader.id.trim() ||
    typeof rawHeader.cwd !== 'string'
  ) {
    throw new AgentConversationCopyError('Pi could not read a valid session header to fork.')
  }
  const version = typeof rawHeader.version === 'number' ? rawHeader.version : 1
  const cloned = records.map((record) => ({ ...record }))
  let v1FileIndexToId: Map<string, string> | undefined
  if (version < 2) {
    v1FileIndexToId = new Map()
    const usedIds = new Set<string>()
    let previousId: string | null = null
    for (const [fileIndex, entry] of cloned.entries()) {
      if (entry.type === 'session') {
        entry.version = 2
        continue
      }
      const id = generatePiShortId(usedIds)
      entry.id = id
      entry.parentId = previousId
      previousId = id
      v1FileIndexToId.set(`#${fileIndex}`, id)
      if (entry.type === 'compaction' && typeof entry.firstKeptEntryIndex === 'number') {
        const target = cloned[entry.firstKeptEntryIndex]
        if (target && target.type !== 'session' && typeof target.id === 'string') {
          entry.firstKeptEntryId = target.id
        }
        delete entry.firstKeptEntryIndex
      }
    }
  }
  if (version < CURRENT_PI_SESSION_VERSION) {
    for (const entry of cloned) {
      if (entry.type === 'session') {
        entry.version = CURRENT_PI_SESSION_VERSION
        continue
      }
      if (entry.type === 'message') {
        const message = asRecord(entry.message)
        if (message?.role === 'hookMessage') {
          entry.message = { ...message, role: 'custom' }
        }
      }
    }
  }
  const entries: PiSessionTreeEntry[] = []
  for (const entry of cloned) {
    if (entry.type === 'session') {
      continue
    }
    const { type, id, parentId } = entry
    if (
      typeof type !== 'string' ||
      typeof id !== 'string' ||
      !id ||
      !(parentId === null || typeof parentId === 'string')
    ) {
      throw new AgentConversationCopyError('Pi session contains an entry without valid tree links.')
    }
    entries.push({ ...entry, type, id, parentId })
  }
  return {
    header: {
      type: 'session',
      version: CURRENT_PI_SESSION_VERSION,
      id: rawHeader.id,
      timestamp:
        typeof rawHeader.timestamp === 'string' ? rawHeader.timestamp : new Date().toISOString(),
      cwd: rawHeader.cwd,
      ...(typeof rawHeader.parentSession === 'string'
        ? { parentSession: rawHeader.parentSession }
        : {})
    },
    entries,
    ...(v1FileIndexToId ? { v1FileIndexToId } : {})
  }
}

export function parsePiSessionTranscript(content: string): ParsedPiSessionTranscript {
  const records: Record<string, unknown>[] = []
  for (const line of content.split('\n')) {
    if (!line.trim()) {
      continue
    }
    const record = parseJsonObject(line)
    if (record) {
      records.push(record)
    }
  }
  const { header, entries, v1FileIndexToId } = normalizeEntriesToV3(records)
  const entriesById = new Map<string, PiSessionTreeEntry>()
  const labelsById = new Map<string, string>()
  const labelTimestampsById = new Map<string, string>()
  let activeLeafId: string | null = null
  for (const entry of entries) {
    if (entriesById.has(entry.id)) {
      throw new AgentConversationCopyError('Pi session contains duplicate entry IDs.')
    }
    entriesById.set(entry.id, entry)
    activeLeafId = entry.id
    if (entry.type === 'label' && typeof entry.targetId === 'string') {
      if (typeof entry.label === 'string' && entry.label.length > 0) {
        labelsById.set(entry.targetId, entry.label)
        if (typeof entry.timestamp === 'string') {
          labelTimestampsById.set(entry.targetId, entry.timestamp)
        }
      } else {
        labelsById.delete(entry.targetId)
        labelTimestampsById.delete(entry.targetId)
      }
    }
  }
  return {
    header,
    entriesById,
    activeLeafId,
    labelsById,
    labelTimestampsById,
    ...(v1FileIndexToId ? { v1FileIndexToId } : {})
  }
}

export function walkPiBranch(
  entriesById: ReadonlyMap<string, PiSessionTreeEntry>,
  targetLeafId: string
): PiSessionTreeEntry[] {
  const path: PiSessionTreeEntry[] = []
  const visited = new Set<string>()
  let currentId: string | null = targetLeafId
  while (currentId !== null) {
    if (visited.has(currentId)) {
      throw new AgentConversationCopyError('Pi session branch contains a cycle.')
    }
    const entry = entriesById.get(currentId)
    if (!entry) {
      throw new AgentConversationCopyError('Pi session branch references a missing entry.')
    }
    visited.add(currentId)
    path.push(entry)
    currentId = entry.parentId
  }
  path.reverse()
  return path
}
