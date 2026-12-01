// Perf contract: repeated mobile bot-list refreshes through phoneBotSchema -> publishHostBots must
// structurally share unchanged offerAnswers so the WeakMap dismissal index in botCreateOfferState
// stays warm (0 rebuilds on identical refreshes and unrelated bot updates at H=1,000 and H=10,000),
// while genuine immutable dismissals/releases and host/bot switches invalidate immediately.
import { describe, expect, it, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../../src/shared/agent-session/journal/agent-session-journal-item-key'
import { withBotOfferAnswer, type BotOfferAnswer } from '../../../src/shared/bots/bot-offer-answers'
import {
  botCreateOfferCardId,
  botCreateOfferState,
  type BotCreateOffer
} from '../../../src/shared/bots/bot-proposal'
import { publishHostBot, publishHostBots, readHostBotsEntry } from './host-bot-store'
import { phoneBotSchema } from './host-bots-operations'

const MOUNTED_CARDS = 25

function makeOffer(botId: string, index: number): BotCreateOffer {
  return {
    botId,
    offerId: `open-offer-${index}`,
    offeredAt: 1000 + index,
    proposal: {
      name: `Suggested bot ${index}`,
      purpose: 'Handles a focused workflow.'
    }
  }
}

function makeRawPhoneBot(
  id: string,
  name: string,
  offerAnswers: readonly BotOfferAnswer[],
  overrides: Record<string, unknown> = {}
) {
  return {
    id,
    name,
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    avatar: null,
    paused: false,
    agent: 'claude',
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    offerAnswers: offerAnswers.map((entry) => ({ ...entry })),
    ...overrides
  }
}

function makeHistory(size: number, prefix: string): BotOfferAnswer[] {
  return Array.from({ length: size }, (_, index) => ({
    cardId: agentJournalSubmissionKey(botCreateOfferCardId(`${prefix}-${index}`)),
    dismissed: true as const
  }))
}

function countCreateOfferDecodes(run: () => void): number {
  let decodes = 0
  const spy = vi.spyOn(globalThis, 'decodeURIComponent').mockImplementation((encoded) => {
    if (String(encoded).startsWith('bot-create-offer%3A')) {
      decodes += 1
    }
    return decodeURIComponentOriginal(String(encoded))
  })
  try {
    run()
  } finally {
    spy.mockRestore()
  }
  return decodes
}

const decodeURIComponentOriginal = globalThis.decodeURIComponent

describe('mobile host-bot-store refresh structural sharing performance contract', () => {
  it.each([1_000, 10_000])(
    'keeps the WeakMap dismissal index warm across identical refreshes, unrelated changes, and reorders at H=%i',
    (historySize) => {
      const hostKey = `host-perf-${historySize}`
      const otherHostKey = `host-other-${historySize}`
      const history = makeHistory(historySize, `old-${historySize}`)
      const cards = Array.from({ length: MOUNTED_CARDS }, (_, index) =>
        makeOffer('proposer', index)
      )

      const evaluateAll = (key: string, expectedFirst: 'open' | 'dismissed' = 'open'): number =>
        countCreateOfferDecodes(() => {
          const bots = readHostBotsEntry(key)?.bots ?? []
          const proposer = bots.find((entry) => entry.id === 'proposer')!
          for (let index = 0; index < cards.length; index += 1) {
            const offer = cards[index]!
            const cardId = agentJournalSubmissionKey(botCreateOfferCardId(offer.offerId))
            const state = botCreateOfferState(offer, proposer, bots, cardId)
            expect(state).toEqual({ kind: index === 0 ? expectedFirst : 'open' })
          }
        })

      // Four identical parsed replies: only the first builds the index; refreshes 2..4 perform 0 decodes.
      const decodesPerReply: number[] = []
      for (let round = 0; round < 4; round += 1) {
        const parsed = phoneBotSchema.parse(makeRawPhoneBot('proposer', 'Home', history))
        publishHostBots(hostKey, { bots: [parsed], hideBotCreated: false })
        decodesPerReply.push(evaluateAll(hostKey))
      }
      expect(decodesPerReply).toEqual([historySize, 0, 0, 0])

      // Unrelated field change on the same bot + an added bot reordered before proposer: 0 rebuilds.
      const reordered = [
        phoneBotSchema.parse(makeRawPhoneBot('sibling', 'Sibling', [])),
        phoneBotSchema.parse(
          makeRawPhoneBot('proposer', 'Home renamed', history, { paused: true, updatedAt: 999 })
        )
      ]
      publishHostBots(hostKey, { bots: reordered, hideBotCreated: false })
      expect(evaluateAll(hostKey)).toBe(0)

      // Single-bot edit unrelated to offerAnswers via publishHostBot: 0 rebuilds.
      publishHostBot(
        hostKey,
        phoneBotSchema.parse(
          makeRawPhoneBot('proposer', 'Home renamed', history, { paused: false, updatedAt: 1000 })
        )
      )
      expect(evaluateAll(hostKey)).toBe(0)

      // Genuine immutable dismissal invalidates immediately and flips only the target card.
      const targetCardId = agentJournalSubmissionKey(botCreateOfferCardId(cards[0]!.offerId))
      const dismissedHistory = withBotOfferAnswer(history, {
        cardId: targetCardId,
        dismissed: true
      })
      publishHostBot(
        hostKey,
        phoneBotSchema.parse(makeRawPhoneBot('proposer', 'Home renamed', dismissedHistory))
      )
      expect(evaluateAll(hostKey, 'dismissed')).toBe(historySize + 1)
      expect(evaluateAll(hostKey, 'dismissed')).toBe(0)

      // Genuine immutable release reopens the card immediately.
      const releasedHistory = withBotOfferAnswer(dismissedHistory, {
        cardId: targetCardId,
        release: 'dismissed'
      })
      publishHostBots(hostKey, {
        bots: [phoneBotSchema.parse(makeRawPhoneBot('proposer', 'Home renamed', releasedHistory))],
        hideBotCreated: false
      })
      expect(evaluateAll(hostKey, 'open')).toBe(historySize)

      // Host isolation: another host with the same bot id keeps its own state.
      publishHostBots(otherHostKey, {
        bots: [phoneBotSchema.parse(makeRawPhoneBot('proposer', 'Other Host', dismissedHistory))],
        hideBotCreated: false
      })
      expect(evaluateAll(otherHostKey, 'dismissed')).toBe(historySize + 1)
      expect(evaluateAll(hostKey, 'open')).toBe(0)

      // Deletion drops the removed bot cleanly.
      publishHostBots(hostKey, { bots: [], hideBotCreated: false })
      expect(readHostBotsEntry(hostKey)?.bots).toEqual([])
      publishHostBots(otherHostKey, { bots: [], hideBotCreated: false })
    }
  )
})
