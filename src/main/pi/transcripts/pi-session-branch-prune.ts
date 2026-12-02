import { randomUUID } from 'node:crypto'
import { parseAgentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'
import { AgentConversationCopyError } from '../../native-chat/conversation-adoption/agent-conversation-copy-error'
import type { StructuredAgentSessionConversationCopyInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-conversation-copy-input'
import {
  CURRENT_PI_SESSION_VERSION,
  generatePiShortId,
  walkPiBranch,
  type ParsedPiSessionTranscript,
  type PiSessionHeader,
  type PiSessionTreeEntry
} from './pi-session-transcript-parse'

export { parsePiSessionTranscript, walkPiBranch } from './pi-session-transcript-parse'

export type MaterializedPiBranch = {
  sessionId: string
  fileName: string
  content: string
  coverageIds: string[]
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

function lastMessageOnBranch(
  branch: readonly PiSessionTreeEntry[]
): PiSessionTreeEntry | undefined {
  for (let index = branch.length - 1; index >= 0; index -= 1) {
    const entry = branch[index]
    if (entry?.type === 'message') {
      return entry
    }
  }
  return undefined
}

function requireSettledLeaf(
  entry: PiSessionTreeEntry,
  activeBranch: readonly PiSessionTreeEntry[],
  checkpoint: NonNullable<StructuredAgentSessionConversationCopyInput['checkpoint']>,
  activeLeafId: string
): void {
  if (checkpoint.settled || entry.id !== activeLeafId) {
    return
  }
  const lastMessage = lastMessageOnBranch(activeBranch)
  if (lastMessage && isUnsettledPiTranscriptTail(lastMessage)) {
    throw new AgentConversationCopyError(
      'Pi is still finishing this response. Wait for it to finish, then try again.'
    )
  }
}

export function resolvePiCheckpointLeaf(
  parsed: ParsedPiSessionTranscript,
  checkpoint: StructuredAgentSessionConversationCopyInput['checkpoint'],
  sourcePath?: string
): string {
  const activeLeafId = parsed.activeLeafId
  if (!activeLeafId) {
    throw new AgentConversationCopyError('Pi has no saved conversation entries to copy.')
  }
  const activeBranch = walkPiBranch(parsed.entriesById, activeLeafId)
  if (!checkpoint) {
    return activeLeafId
  }
  // Live Pi RPC messages also use `legacy:pi:<orcaSessionId>:item:p:...` keys; prefer turnId first.
  if (checkpoint.turnId && parsed.entriesById.has(checkpoint.turnId)) {
    const target = parsed.entriesById.get(checkpoint.turnId)!
    requireSettledLeaf(target, activeBranch, checkpoint, activeLeafId)
    return target.id
  }
  const parsedKey = parseAgentJournalItemKey(checkpoint.selectedItemId)
  if (parsedKey?.provider === 'legacy' && parsedKey.agent === 'pi') {
    const resolvedId = parsed.v1FileIndexToId?.get(parsedKey.recordId) ?? parsedKey.recordId
    const startIndex = activeBranch.findIndex((entry) => entry.id === resolvedId)
    if (startIndex !== -1) {
      let endIndex = startIndex
      for (let index = startIndex + 1; index < activeBranch.length; index += 1) {
        if (isTopLevelUserMessage(activeBranch[index]!)) {
          break
        }
        endIndex = index
      }
      const target = activeBranch[endIndex]!
      requireSettledLeaf(target, activeBranch, checkpoint, activeLeafId)
      return target.id
    }
    if (
      sourcePath !== undefined &&
      (parsedKey.sessionId === sourcePath || parsedKey.sessionId === parsed.header.parentSession)
    ) {
      throw new AgentConversationCopyError(
        'Pi could not locate this imported response on the active session branch.'
      )
    }
  }
  if (checkpoint.latest) {
    const tail = activeBranch.at(-1)!
    requireSettledLeaf(tail, activeBranch, checkpoint, activeLeafId)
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
    // Intermediate branch file only: Pi's forkFrom rewrites the header cwd to its launch directory.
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
      id: generatePiShortId(usedIds),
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
      id: generatePiShortId(usedIds),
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
