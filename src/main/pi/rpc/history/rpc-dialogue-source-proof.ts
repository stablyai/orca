import { createHash } from 'node:crypto'
import { open, stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionProviderHandleLink } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { decodePiHistoryClaim } from './rpc-history-journal-view'

const MAX_NATIVE_BYTES = 32 * 1024 * 1024
const MAX_ENTRIES = 50_000
type JsonRecord = Record<string, unknown>
type Role = 'user' | 'assistant'
type ExcludedBlocks = { image: number; thinking: number; toolCall: number }

export type PiDialogueSourceProof = {
  provider_binding_sha256: string
  native_entry_count: number
  native_excluded_blocks: ExcludedBlocks
  visible: string[]
  stability: string
}

export function hasDialogueText(text: string): boolean {
  // Protocol whitespace: Unicode White_Space, U+001C–001F and U+FEFF.
  for (const character of text) {
    const n = character.charCodeAt(0)
    if (!(
      (n >= 9 && n <= 13) ||
      (n >= 28 && n <= 32) ||
      (n >= 0x2000 && n <= 0x200a) ||
      [0x85, 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff].includes(n)
    )) {
      return true
    }
  }
  return false
}

export function dialogueDigest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function unavailable(): never {
  throw new Error(
    'Complete Pi source proof unavailable: missing native entries, fork or stale lineage.'
  )
}

function record(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function id(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9_-]{1,128}$/i.test(value)
}

function nativeText(message: JsonRecord, role: Role, excluded: ExcludedBlocks): string {
  if (role === 'user' && typeof message.content === 'string') {
    return message.content
  }
  if (!Array.isArray(message.content)) {
    unavailable()
  }
  return message.content
    .map((block: unknown) => {
      if (!record(block) || typeof block.type !== 'string') {
        unavailable()
      }
      if (block.type === 'text') {
        return typeof block.text === 'string' ? block.text : unavailable()
      }
      if (
        block.type === 'image' ||
        (role === 'assistant' && (block.type === 'thinking' || block.type === 'toolCall'))
      ) {
        excluded[block.type]++
        return ''
      }
      return unavailable()
    })
    .join('')
}

/** V3 only: the full native file must be one linear ancestry with its claimed leaf intact. */
export function provePiDialogueSource(
  text: string,
  expectedLeaf: string,
  sessionId: string,
  cursor: AgentJournalCursor
): PiDialogueSourceProof {
  if (!text.endsWith('\n')) {
    unavailable()
  }
  const lines = text.slice(0, -1).split('\n')
  if (lines.length < 2 || lines.length > MAX_ENTRIES + 1) {
    unavailable()
  }
  const header: unknown = JSON.parse(lines[0])
  if (!record(header) || header.type !== 'session' || header.version !== 3 || !id(header.id)) {
    unavailable()
  }
  const seen = new Set<string>()
  const visible: string[] = []
  const native_excluded_blocks: ExcludedBlocks = { image: 0, thinking: 0, toolCall: 0 }
  let parent: string | null = null
  for (const line of lines.slice(1)) {
    const entry: unknown = JSON.parse(line)
    if (!record(entry) || !id(entry.id) || seen.has(entry.id) || entry.parentId !== parent) {
      unavailable()
    }
    if (
      entry.type === 'branch_summary' ||
      (entry.type === 'compaction' &&
        (!id(entry.firstKeptEntryId) || !seen.has(entry.firstKeptEntryId)))
    ) {
      unavailable()
    }
    if (entry.type === 'message') {
      if (!record(entry.message) || typeof entry.message.role !== 'string') {
        unavailable()
      }
      const role = entry.message.role
      if (role === 'user' || role === 'assistant') {
        const words = nativeText(entry.message, role, native_excluded_blocks)
        if (hasDialogueText(words)) {
          visible.push(dialogueDigest([role, words]))
        }
      } else if (!['toolResult', 'system', 'custom', 'bashExecution'].includes(role)) {
        unavailable()
      }
    } else if (
      ![
        'model_change',
        'thinking_level_change',
        'compaction',
        'custom',
        'custom_message',
        'label',
        'session_info',
        'context_edit'
      ].includes(String(entry.type))
    ) {
      unavailable()
    }
    seen.add(entry.id)
    parent = entry.id
  }
  if (parent !== expectedLeaf || !visible.length) {
    unavailable()
  }
  return {
    provider_binding_sha256: dialogueDigest([
      'orca-pi-linear-history/v1',
      sessionId,
      cursor.epoch,
      cursor.sequence,
      header.id,
      parent
    ]),
    native_entry_count: lines.length - 1,
    native_excluded_blocks,
    visible,
    stability: createHash('sha256').update(text).digest('hex')
  }
}

export async function readPiDialogueSourceProof(
  chain: readonly AgentSessionProviderHandleLink[],
  sessionId: string,
  cursor: AgentJournalCursor
): Promise<PiDialogueSourceProof> {
  try {
    const head = chain.at(-1)
    if (
      !head ||
      head.handle.agent !== 'pi' ||
      head.handle.transport !== 'jsonl-rpc' ||
      !isAbsolute(head.handle.nativeId) ||
      chain.some(
        (link) =>
          link.origin === 'forked' ||
          !!link.replaces ||
          link.handle.agent !== 'pi' ||
          link.handle.transport !== 'jsonl-rpc' ||
          link.handle.nativeId !== head.handle.nativeId
      )
    ) {
      unavailable()
    }
    const claim = decodePiHistoryClaim(head.handle.resumeCursor)
    if (!claim || claim.epoch !== cursor.epoch || claim.sequence !== cursor.sequence) {
      unavailable()
    }
    const file = await open(head.handle.nativeId, 'r')
    try {
      const before = await file.stat({ bigint: true })
      if (!before.isFile() || before.size < 1n || before.size > BigInt(MAX_NATIVE_BYTES)) {
        unavailable()
      }
      const bytes = Buffer.alloc(Number(before.size))
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
      const [after, named] = await Promise.all([
        file.stat({ bigint: true }),
        stat(head.handle.nativeId, { bigint: true })
      ])
      if (
        bytesRead !== bytes.length ||
        [after, named].some(
          (s) =>
            s.dev !== before.dev ||
            s.ino !== before.ino ||
            s.size !== before.size ||
            s.mtimeNs !== before.mtimeNs ||
            s.ctimeNs !== before.ctimeNs
        )
      ) {
        unavailable()
      }
      return provePiDialogueSource(
        new TextDecoder('utf-8', { fatal: true }).decode(bytes),
        claim.entry,
        sessionId,
        cursor
      )
    } finally {
      await file.close()
    }
  } catch {
    // Do not expose native paths, IDs, or JSON errors.
    unavailable()
  }
}
