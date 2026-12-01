import { describe, expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type { Bot } from '../../shared/bot-types'
import { BOT_CREATE_OFFER_COPY, botCreateOfferView } from '../../shared/bots/bot-create-offer-view'
import {
  answerBotOffer,
  BOT_OFFER_DISMISS_ANSWER,
  type BotOfferAnswerUpdate
} from '../../shared/bots/bot-offer-answers'
import {
  botCreateOfferCardId,
  botCreateOfferState,
  type BotCreateOffer
} from '../../shared/bots/bot-proposal'
import { applyBotUpdates } from '../../shared/rpc-contract/bots-params'
import type { RpcContext } from '../runtime/rpc/core'
import { BOT_METHODS } from '../runtime/rpc/methods/bots'
import { botOfferCreation } from './bot-offer-creation'

function makeBot(id: string, name: string): Bot {
  return {
    id,
    name,
    hostId: 'local',
    folder: id,
    folderWorkspaceId: `fw-${id}`,
    agent: 'claude',
    avatar: null,
    paused: false,
    notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
    members: [],
    slack: null,
    linear: null,
    github: null,
    chatSessionId: null,
    createdAt: 1,
    updatedAt: 1
  }
}

const OFFER: BotCreateOffer = {
  botId: 'proposer',
  offerId: 'offer-1',
  offeredAt: 1000,
  proposal: {
    name: 'Remote servers bot',
    purpose: 'Owns remote server setup and updates.'
  }
}

// Real transcript rows carry the journal-encoded key (`orca:bot-create-offer%3A<offerId>`).
const CARD_ID = agentJournalSubmissionKey(botCreateOfferCardId(OFFER.offerId))
const say = (id: keyof typeof BOT_CREATE_OFFER_COPY) => BOT_CREATE_OFFER_COPY[id]

function makeHost() {
  let bots: Bot[] = [makeBot('proposer', 'Home')]
  let nextId = 1
  const sent: string[] = []
  const store = {
    getBots: () => bots,
    saveBot: (bot: Bot) => {
      bots = [...bots.filter((entry) => entry.id !== bot.id), bot]
    }
  }
  const createFromOffer = botOfferCreation({
    queue: async (work) => work(store),
    makeBot: async (_store, input) => makeBot(`created-${nextId++}`, input.name),
    saved: async () => {}
  })
  const updateOfferAnswer = async (offerAnswer: BotOfferAnswerUpdate) => {
    const proposer = bots.find((entry) => entry.id === 'proposer')!
    store.saveBot(applyBotUpdates(proposer, { offerAnswer }))
  }
  const dismiss = () =>
    answerBotOffer(
      { cardId: CARD_ID, dismissed: true },
      {
        update: updateOfferAnswer,
        send: async () => {
          sent.push(BOT_OFFER_DISMISS_ANSWER)
          return true
        }
      }
    )
  return {
    bots: () => bots,
    proposer: () => bots.find((entry) => entry.id === 'proposer')!,
    sent,
    createFromOffer,
    dismiss
  }
}

describe('bot create offer dismissal and acceptance state machine', () => {
  it('moves the card to a durable terminal dismissed state with exactly one Dismiss receipt and blocks stale create', async () => {
    const host = makeHost()

    // Concurrent/duplicate clicks on Not now send exactly one Dismiss receipt.
    const [first, second] = await Promise.all([host.dismiss(), host.dismiss()])
    expect([first, second].sort()).toEqual(['already_answered', 'sent'])
    expect(host.sent).toEqual(['Dismiss'])

    // Card state & view are terminally dismissed with no Create/Edit/Rename actions.
    const state = botCreateOfferState(OFFER, host.proposer(), host.bots())
    expect(state).toEqual({ kind: 'dismissed' })
    const view = botCreateOfferView(OFFER, state, undefined, 0, say)
    expect(view.open).toBeNull()
    expect(view.line).toEqual({ kind: 'dismissed', text: 'Dismissed' })

    // A stale device or open Edit dialog trying to create from the dismissed offer is refused.
    const staleCreate = await host.createFromOffer({
      name: OFFER.proposal.name,
      agent: 'claude',
      fromOffer: { botId: OFFER.botId, offerId: OFFER.offerId }
    })
    expect(staleCreate).toMatchObject({ bot: null, existing: false, dismissed: true })
    expect(host.bots().map((b) => b.id)).toEqual(['proposer'])
  })

  it('preserves accepted create idempotency and blocks stale dismiss from sending Dismiss after creation', async () => {
    const host = makeHost()

    const first = await host.createFromOffer({
      name: OFFER.proposal.name,
      agent: 'claude',
      fromOffer: { botId: OFFER.botId, offerId: OFFER.offerId }
    })
    expect(first.existing).toBe(false)
    expect(first.bot?.id).toBe('created-1')

    // Duplicate create returns the existing bot.
    const duplicate = await host.createFromOffer({
      name: OFFER.proposal.name,
      agent: 'claude',
      fromOffer: { botId: OFFER.botId, offerId: OFFER.offerId }
    })
    expect(duplicate).toEqual({ bot: first.bot, existing: true })

    // Stale dismiss after creation is refused and sends zero Dismiss messages.
    expect(await host.dismiss()).toBe('already_answered')
    expect(host.sent).toEqual([])
    expect(botCreateOfferState(OFFER, host.proposer(), host.bots())).toEqual({
      kind: 'created',
      botId: 'created-1'
    })
  })

  it('refuses non-owner bots.update callers trying to mutate offerAnswer', async () => {
    const updateMethod = BOT_METHODS.find((method) => method.name === 'bots.update')!
    let updateCalled = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ownerOnly rejects before runtime is read.
    const context = {
      caller: { kind: 'local-cli' },
      runtime: {
        bots: {
          update: async () => {
            updateCalled = true
            return makeBot('proposer', 'Home')
          }
        }
      }
    } as unknown as RpcContext

    await expect(
      updateMethod.handler(
        {
          botId: 'proposer',
          updates: { offerAnswer: { cardId: CARD_ID, dismissed: true, claim: true } }
        },
        context
      )
    ).rejects.toThrow('Only your owner answers offer cards, in Orca.')
    expect(updateCalled).toBe(false)
  })
})
