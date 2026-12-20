import type { AgentSessionBotContextKeys } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { TurnEndedRows } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'
import type { BotTurnGiven as Given } from './bot-turn-given'
import { botTurnFingerprint as fingerprint } from './bot-turn-memory-update'
import { turnRows, turnSettledAt } from './bot-turn-rows'
import { writtenHomeFileText } from './bot-turn-source'

export async function settleDisabledBotTurnEnd(input: {
  sessionId: string
  turnId: string
  entry: Pick<Given, 'folder' | 'soul' | 'turnEpoch' | 'lastTurnCompletedAt'>
  given: ReadonlyMap<string, Given>
  endEpoch: number
  compactionGen: number
  readItems: (since: number | null) => Promise<TurnEndedRows>
  compactionGeneration: (sessionId: string) => number
  update: (sessionId: string, fields: Partial<Omit<Given, 'botId' | 'folder'>>) => void
  recordBotContextKeys?: (keys: AgentSessionBotContextKeys) => void
}): Promise<void> {
  const journal = await input.readItems(null)
  const now = input.given.get(input.sessionId) ?? input.entry
  if (now.turnEpoch !== input.endEpoch) {
    return
  }
  const rows = turnRows(journal, input.turnId, journal.items)
  const soulEdit = writtenHomeFileText(rows, input.entry.folder, 'SOUL.md')
  const settledAt = turnSettledAt(
    journal.items,
    journal.items,
    input.turnId,
    now.lastTurnCompletedAt
  )
  const uncompacted = input.compactionGeneration(input.sessionId) === input.compactionGen
  const knownSoul =
    uncompacted && now.soul !== null && soulEdit?.text != null ? fingerprint(soulEdit.text) : null
  const invalidatedSoul =
    uncompacted && now.soul !== null && soulEdit !== null && soulEdit.text === null
  const soul = knownSoul ?? (invalidatedSoul ? null : undefined)
  if (settledAt === null && soul === undefined) {
    return
  }
  input.update(input.sessionId, {
    ...(settledAt !== null ? { lastTurnCompletedAt: settledAt, turnActive: false } : {}),
    ...(soul !== undefined ? { soul } : {})
  })
  if (soul !== null && soul !== undefined) {
    input.recordBotContextKeys?.({ soul })
  }
}
