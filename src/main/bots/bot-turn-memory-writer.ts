import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { type BotMemoryChange, onlyBotMemoryFactsChanged } from '../../shared/bot-memory-lines'
import { memoryFactProof } from './bot-turn-source'
import { type BotChatJournal, type BotTurnBeside, peerTurnRows } from './bot-turn-rows'

/** Bound peer journal reads when many chats overlap on one bot. */
export const MAX_CONCURRENT_WRITER_PEERS = 8

export async function memoryWriter(
  chats: BotChatJournal,
  alongside: () => Promise<readonly BotTurnBeside[]>,
  sessionId: string,
  ownRows: readonly AgentJournalRenderItem[],
  windowEdited: boolean,
  folder: string,
  before: string,
  after: string,
  change: BotMemoryChange,
  opened: number | null
): Promise<string> {
  const onlyFacts = onlyBotMemoryFactsChanged(before, after)
  if (!onlyFacts && !windowEdited) {
    return ''
  }
  const peers = await alongside()
  if (peers.length === 0) {
    return windowEdited ? sessionId : ''
  }
  if (peers.length > MAX_CONCURRENT_WRITER_PEERS || !onlyFacts) {
    return ''
  }
  const ownProof = windowEdited ? memoryFactProof(ownRows, folder, change, before) : 'none'
  if (ownProof === 'truncated') {
    return ''
  }
  const writers = ownProof === 'wrote' ? [sessionId] : []
  const peerRowsList = await Promise.all(
    peers.map((peer) => chats.latestTurn(peer.sessionId).catch(() => null))
  )
  // A failed or truncated peer read is missing evidence, not proof that the peer wrote nothing.
  if (peerRowsList.some((rows) => rows === null)) {
    return ''
  }
  for (const [index, peer] of peers.entries()) {
    const proof = memoryFactProof(
      peerTurnRows(peerRowsList[index] ?? [], peer, opened),
      folder,
      change,
      before
    )
    if (proof === 'truncated') {
      return ''
    }
    if (proof === 'wrote') {
      writers.push(peer.sessionId)
      if (writers.length > 1) {
        return ''
      }
    }
  }
  return writers.length === 1 ? writers[0]! : ''
}
