import { randomUUID } from 'node:crypto'
import { parseAgentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { parseJsonObject } from '../../ai-vault/parsing/session-json-object'
import { AgentConversationCopyError } from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import type { StructuredAgentSessionConversationCopyInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-conversation-copy-input'

const CURRENT_PI_SESSION_VERSION = 3

type PiSessionHeader = {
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
}

export type MaterializedPiBranch = {
  sessionId: string
  fileName: string
  content: string
  coverageIds: string[]
}

function generateShortId(usedIds: Set<string>): string {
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
  if (version < 2) {
    const usedIds = new Set<string>()
    let previousId: string | null = null
    for (const entry of cloned) {
      if (entry.type === 'session') {
        entry.version = 2
        continue
      }
      const id = generateShortId(usedIds)
      entry.id = id
      entry.parentId = previousId
      previousId = id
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
    if (
      typeof entry.type !== 'string' ||
      typeof entry.id !== 'string' ||
      !entry.id ||
      !(entry.parentId === null || typeof entry.parentId === 'string')
    ) {
      throw new AgentConversationCopyError('Pi session contains an entry without valid tree links.')
    }
    entries.push(entry as PiSessionTreeEntry)
  }
  return {
    header: {
      type: 'session',
      version: CURRENT_PI_SESSION_VERSION,
      id: rawHeader.id,
      timestamp: typeof rawHeader.timestamp === 'string' ? rawHeader.timestamp : new Date().toISOString(),
      cwd: rawHeader.cwd,
      ...(typeof rawHeader.parentSession === 'string'
        ? { parentSession: rawHeader.parentSession }
        : {})
    },
    entries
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
  const { header, entries } = normalizeEntriesToV3(records)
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
  return { header, entriesById, activeLeafId, labelsById, labelTimestampsById }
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

function isTopLevelUserMessage(entry: PiSessionTreeEntry): boolean {
  return entry.type === 'message' && asRecord(entry.message)?.role === 'user'
}

function isUnsettledPiTranscriptTail(entry: PiSessionTreeEntry): boolean {
  if (entry.type !== 'message') {
    return false
  }
  const message = asRecord(entry.message)
  if (!message) {
    return false
  }
  if (message.role === 'user' || message.role === 'toolResult') {
    return true
  }
  return message.role === 'assistant' && message.stopReason === 'toolUse'
}

function requireSettledLeaf(
  entry: PiSessionTreeEntry,
  checkpoint: NonNullable<StructuredAgentSessionConversationCopyInput['checkpoint']>,
  activeLeafId: string
): void {
  if (!checkpoint.settled && entry.id === activeLeafId && isUnsettledPiTranscriptTail(entry)) {
    throw new AgentConversationCopyError(
      'Pi is still finishing this response. Wait for it to finish, then try again.'
    )
  }
}

export function resolvePiCheckpointLeaf(
  parsed: ParsedPiSessionTranscript,
  checkpoint: StructuredAgentSessionConversationCopyInput['checkpoint']
): string {
  const activeLeafId = parsed.activeLeafId
  if (!activeLeafId) {
    throw new AgentConversationCopyError('Pi has no saved conversation entries to copy.')
  }
  const activeBranch = walkPiBranch(parsed.entriesById, activeLeafId)
  if (!checkpoint) {
    return activeLeafId
  }
  const parsedKey = parseAgentJournalItemKey(checkpoint.selectedItemId)
  if (parsedKey?.provider === 'legacy' && parsedKey.agent === 'pi') {
    const startIndex = activeBranch.findIndex((entry) => entry.id === parsedKey.recordId)
    if (startIndex < 0) {
      throw new AgentConversationCopyError(
        'Pi could not locate this imported response on the active session branch.'
      )
    }
    let endIndex = startIndex
    for (let index = startIndex + 1; index < activeBranch.length; index += 1) {
      if (isTopLevelUserMessage(activeBranch[index]!)) {
        break
      }
      endIndex = index
    }
    const target = activeBranch[endIndex]!
    requireSettledLeaf(target, checkpoint, activeLeafId)
    return target.id
  }
  if (checkpoint.turnId && parsed.entriesById.has(checkpoint.turnId)) {
    const target = parsed.entriesById.get(checkpoint.turnId)!
    requireSettledLeaf(target, checkpoint, activeLeafId)
    return target.id
  }
  if (checkpoint.latest) {
    const tail = activeBranch.at(-1)!
    requireSettledLeaf(tail, checkpoint, activeLeafId)
    return activeLeafId
  }
  throw new AgentConversationCopyError(
    'Pi cannot fork an earlier response from a chat recorded before checkpoint anchors were saved. Fork the latest response instead.'
  )
}

export function materializePiBranchedSession(
  parsed: ParsedPiSessionTranscript,
  targetLeafId: string,
  options: { parentSession: string; title?: string; now?: Date }
): MaterializedPiBranch {
  const branch = walkPiBranch(parsed.entriesById, targetLeafId)
  if (branch.length === 0) {
    throw new AgentConversationCopyError('Pi has no entries along the selected branch.')
  }
  const pathWithoutLabels: PiSessionTreeEntry[] = []
  const replacementByLabelId = new Map<string, string>()
  const pendingLabelIds: string[] = []
  let parentId: string | null = null
  for (const entry of branch) {
    if (entry.type === 'label') {
      pendingLabelIds.push(entry.id)
      continue
    }
    for (const labelId of pendingLabelIds) {
      replacementByLabelId.set(labelId, entry.id)
    }
    pendingLabelIds.length = 0
    if (entry.type === 'compaction' && typeof entry.firstKeptEntryId === 'string') {
      const remapped =
        entry.firstKeptEntryId === entry.id
          ? entry.id
          : (replacementByLabelId.get(entry.firstKeptEntryId) ?? entry.firstKeptEntryId)
      pathWithoutLabels.push({ ...entry, parentId, firstKeptEntryId: remapped })
    } else {
      pathWithoutLabels.push({ ...entry, parentId })
    }
    parentId = entry.id
  }
  const now = options.now ?? new Date()
  const timestamp = now.toISOString()
  const fileTimestamp = timestamp.replace(/[:.]/g, '-')
  const newSessionId = randomUUID()
  const header: PiSessionHeader = {
    type: 'session',
    version: CURRENT_PI_SESSION_VERSION,
    id: newSessionId,
    timestamp,
    cwd: parsed.header.cwd,
    parentSession: options.parentSession
  }
  const retainedIds = new Set(pathWithoutLabels.map((entry) => entry.id))
  const usedIds = new Set(retainedIds)
  let tailId: string | null = pathWithoutLabels.at(-1)?.id ?? null
  const trailingEntries: PiSessionTreeEntry[] = []
  for (const [targetId, label] of parsed.labelsById) {
    if (!retainedIds.has(targetId)) {
      continue
    }
    const labelEntry: PiSessionTreeEntry = {
      type: 'label',
      id: generateShortId(usedIds),
      parentId: tailId,
      timestamp: parsed.labelTimestampsById.get(targetId) ?? timestamp,
      targetId,
      label
    }
    trailingEntries.push(labelEntry)
    tailId = labelEntry.id
  }
  const sanitizedTitle = options.title?.replace(/[\r\n]+/g, ' ').trim()
  if (sanitizedTitle) {
    const infoEntry: PiSessionTreeEntry = {
      type: 'session_info',
      id: generateShortId(usedIds),
      parentId: tailId,
      timestamp,
      name: sanitizedTitle
    }
    trailingEntries.push(infoEntry)
    tailId = infoEntry.id
  }
  const writtenEntries = [...pathWithoutLabels, ...trailingEntries]
  const content = `${[header, ...writtenEntries].map((entry) => JSON.stringify(entry)).join('\n')}\n`
  return {
    sessionId: newSessionId,
    fileName: `${fileTimestamp}_${newSessionId}.jsonl`,
    content,
    coverageIds: writtenEntries.map((entry) => entry.id)
  }
}
