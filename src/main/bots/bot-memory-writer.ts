import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { type BotMemoryChange, onlyBotMemoryFactsChanged } from '../../shared/bot-memory-lines'
import { hasOwnerEdit, memoryFactProof, writtenHomeFileText } from './bot-turn-source'
import { type besideTurn, type BotChatJournal, peerTurnRows } from './bot-turn-rows'

/** Bound peer journal reads when many chats overlap on one bot. */
export const MAX_CONCURRENT_WRITER_PEERS = 8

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
    return {
      writer: candidate?.sessionId ?? '',
      // Recheck the peer window after the guarded save, even if only the sources changed.
      label: () => window.inline(evidence),
      partial: candidate?.partial ?? null,
      confirmWriter,
      stillValid: async (label: string | null) =>
        (await confirmWriter()) && window.inline(evidence) === label
    }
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
