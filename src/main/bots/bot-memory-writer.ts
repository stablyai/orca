import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import {
  type BotMemoryChange,
  type BotMemoryMark,
  onlyBotMemoryFactsChanged,
  parseBotMemoryFacts,
  tagBotMemoryChanges
} from '../../shared/bot-memory-lines'
import { errnoCodeOrUnknown } from '../../shared/errors/errno-code'
import type { BotHomeFilesystem } from './bot-home'
import { hasOwnerEdit, memoryFactProof, writtenHomeFileText } from './bot-turn-source'
import { type besideTurn, type BotChatJournal, peerTurnRows } from './bot-turn-rows'

/** Bound peer journal reads when many chats overlap on one bot. */
export const MAX_CONCURRENT_WRITER_PEERS = 8

type MemoryFile = Pick<BotHomeFilesystem, 'readText' | 'replaceText'>

export type SavedMemory = {
  text: string
  kept: BotMemoryChange
  writer?: string
  confirmWriter?: () => Promise<boolean>
}

/** Retry competing edits, but stop on I/O errors without losing a prior successful save. */
export async function saveBotMemoryMarks(
  fs: MemoryFile,
  path: string,
  expected: string,
  text: string
): Promise<'saved' | 'changed' | 'failed'> {
  if (expected === text) {
    return 'saved'
  }
  try {
    return (await fs.replaceText(path, expected, text)) ? 'saved' : 'changed'
  } catch (error) {
    console.warn('[bots] could not save MEMORY.md sources', errnoCodeOrUnknown(error))
    return 'failed'
  }
}

type WriterContext = {
  chats: BotChatJournal
  turns: ReturnType<typeof besideTurn>
  sessionId: string
  ownRows: readonly AgentJournalRenderItem[]
  windowEdited: boolean
  folder: string
  before: string
  opened: number | null
}

type Candidate = {
  sessionId: string
  rows: readonly AgentJournalRenderItem[]
  partial: ReadonlySet<string> | null
}

/** Each attempt to update MEMORY.md must use its own before/after diff and live peers. */
export function memoryAttribution(context: WriterContext) {
  const { turns, folder } = context
  return async (after: string, change: BotMemoryChange) => {
    const window = await turns.sources()
    const find = (includePrompt: boolean) =>
      memoryWriter(context, after, change, window.history, includePrompt)
    const candidate = await find(window.checkPeerSource)
    const evidence =
      candidate && window.history && hasOwnerEdit(candidate.rows, folder)
        ? undefined
        : candidate?.rows
    const confirmWriter = async () => {
      if (
        !candidate ||
        !(await turns.alongside()).some((peer) => peer.sessionId !== candidate.sessionId)
      ) {
        return true
      }
      const last = await find(false)
      return (
        last?.sessionId === candidate.sessionId &&
        (!last.partial || !!candidate.partial?.isSubsetOf(last.partial))
      )
    }
    const partial = candidate?.partial
    const pending = window.inline(evidence) || partial ? 'unknown' : null
    const staged = tagBotMemoryChanges(context.before, after, pending)
    const publish = async (fs: MemoryFile, path: string) => {
      // Sources can change during the guarded save even when the writer stays the same.
      const confirmed = await confirmWriter()
      const label = confirmed ? window.inline(evidence) : 'unknown'
      const mark: BotMemoryMark = partial ? (key) => (partial.has(key) ? label : 'unknown') : label
      const writer = confirmed && !partial ? (candidate?.sessionId ?? '') : ''
      const text = label === pending ? staged : tagBotMemoryChanges(context.before, after, mark)
      if (text === staged) {
        return { text, writer, retry: false }
      }
      const published = await saveBotMemoryMarks(fs, path, staged, text)
      if (published !== 'saved') {
        return { text: staged, writer, retry: published === 'changed' }
      }
      if (label === 'unknown' || ((await confirmWriter()) && window.inline(evidence) === label)) {
        return { text, writer, retry: false }
      }
      const withdrawal = await saveBotMemoryMarks(fs, path, text, staged)
      return {
        text: staged,
        writer: '',
        retry: withdrawal !== 'failed',
        retryWithdrawal:
          withdrawal === 'changed'
            ? () => retryBotMemoryWithdrawal(fs, path, text, staged)
            : undefined
      }
    }
    return { staged, publish, confirmWriter }
  }
}

/** One last guarded withdrawal, limited to fact lines still exactly as we marked them. */
async function retryBotMemoryWithdrawal(
  fs: MemoryFile,
  path: string,
  published: string,
  staged: string
): Promise<void> {
  const latest = await fs.readText(path)
  if (latest === null) {
    return
  }
  const safe = staged.split(/\r?\n/)
  const replacements = new Map<string, string>()
  published.split(/\r?\n/).forEach((line, index) => {
    if (line !== safe[index]) {
      replacements.set(line, safe[index])
    }
  })
  // Keep each original line ending and skip lookalikes inside code fences.
  const parts = latest.split(/(\r?\n)/)
  for (const { line } of parseBotMemoryFacts(latest)) {
    const index = line * 2
    parts[index] = replacements.get(parts[index]) ?? parts[index]
  }
  const repaired = parts.join('')
  if ((await saveBotMemoryMarks(fs, path, latest, repaired)) === 'changed') {
    console.warn('[bots] MEMORY.md changed again while withdrawing an invalid source')
  }
}

async function memoryWriter(
  context: WriterContext,
  after: string,
  change: BotMemoryChange,
  history: string | null,
  includePrompt: boolean
): Promise<Candidate | null> {
  const { chats, turns, sessionId, ownRows, windowEdited, folder, before, opened } = context
  const onlyFacts = onlyBotMemoryFactsChanged(before, after)
  if (!onlyFacts && !windowEdited) {
    return null
  }
  const peers = await turns.alongside()
  const own = { sessionId, rows: ownRows, partial: null }
  if (peers.length === 0 && history === null) {
    return windowEdited && hasOwnerEdit(ownRows, folder) ? own : null
  }
  if (peers.length > MAX_CONCURRENT_WRITER_PEERS || (peers.length > 0 && !onlyFacts)) {
    return null
  }
  const ownProof = windowEdited ? memoryFactProof(ownRows, folder, change, before) : 'none'
  if (ownProof === 'truncated') {
    // A matching full save identifies the chat without proving which facts came from the sender.
    return peers.length === 0 && writtenHomeFileText(ownRows, folder, 'MEMORY.md')?.text === after
      ? { sessionId, rows: [], partial: null }
      : null
  }
  let writer: Candidate | null =
    ownProof === 'wrote' ? own : typeof ownProof === 'object' ? { ...own, ...ownProof } : null
  const proofs = await Promise.all(
    peers.map(async (peer) => {
      const read = async (prompt: boolean) => {
        const items = await chats.latestTurn(peer.sessionId, prompt).catch(() => null)
        if (!items) {
          return null
        }
        const rows = peerTurnRows(items, peer, opened)
        return { rows, proof: memoryFactProof(rows, folder, change, before) }
      }
      const result = await read(includePrompt)
      if (!includePrompt || result?.proof !== 'truncated') {
        return result
      }
      // A successful wider read can still cut a patch. Only retry that same revision.
      const cut = result.rows.find(
        ({ body }) =>
          (body.kind === 'diff' && body.patch.truncated) ||
          (body.kind === 'tool-call' && body.name === 'Diff' && body.output?.truncated)
      )
      if (!cut) {
        return result
      }
      const narrow = await read(false)
      return narrow?.rows.some((row) => row.itemId === cut.itemId && row.revision === cut.revision)
        ? narrow
        : null
    })
  )
  // A failed or truncated peer read is missing evidence, not proof that the peer wrote nothing.
  for (const [index, peer] of peers.entries()) {
    const result = proofs[index]
    if (!result || result.proof === 'truncated' || (result.proof !== 'none' && writer)) {
      return null
    }
    const { rows, proof } = result
    if (proof === 'wrote') {
      writer = { sessionId: peer.sessionId, rows, partial: null }
    } else if (typeof proof === 'object') {
      writer = { sessionId: peer.sessionId, rows, ...proof }
    }
  }
  return writer
}
