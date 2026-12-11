import { describe, expect, it } from 'vitest'
import type { AgentJournalItemBody } from '../../../shared/agent-session/journal/agent-session-journal-types'
import { BotCreateOfferRequest } from '../../../shared/rpc-contract/bots-params'
import {
  botCreateOfferBody,
  botCreateOfferOf,
  proposalCreateParams
} from '../../../shared/bots/bot-proposal'
import {
  BOT_CREATE_OFFER_COPY,
  botCreateOfferAgent
} from '../../../shared/bots/bot-create-offer-view'
import { storedItemBody } from './durable-rows/journal-storage-schema'

// The body as it comes back from the journal's storage, which keeps only the keys it declares.
const stored = (body: AgentJournalItemBody): AgentJournalItemBody =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the storage schema parses exactly the journal body shape.
  storedItemBody.parse(JSON.parse(JSON.stringify(body))) as AgentJournalItemBody

const offer = (agent?: 'claude' | 'grok') => ({
  botId: 'proposer',
  offerId: 'offer-1',
  proposal: { name: 'Design critic', purpose: 'Reviews designs.', ...(agent ? { agent } : {}) },
  offeredAt: 1
})
const say = (id: keyof typeof BOT_CREATE_OFFER_COPY, values?: Record<string, unknown>) =>
  BOT_CREATE_OFFER_COPY[id].replace(/\{\{(\w+)\}\}/g, (_, key: string) => String(values?.[key]))
const proposer = { name: 'Builder', agent: 'codex' }
const label = (agent: string) => agent.toUpperCase()

describe('a card that names its agent', () => {
  it('preserves the Squad and launch settings from the journal through to creation', () => {
    const card = offer('claude')
    const body = botCreateOfferBody(
      {
        ...card,
        proposal: {
          ...card.proposal,
          squadId: 'squad-design',
          launch: { model: 'claude-opus-4-8', options: { effort: 'medium' } }
        }
      },
      'Builder'
    )
    const read = botCreateOfferOf(stored(body))
    expect(
      read && proposalCreateParams(read.proposal, 'claude', { templatePackages: true })
    ).toMatchObject({
      squadId: 'squad-design',
      launch: { model: 'claude-opus-4-8', options: { effort: 'medium' } }
    })
  })

  it('reaches Create as that agent, and builds that read only the old key show the line instead', () => {
    const body = botCreateOfferBody(offer('claude'), 'Builder')
    // A released build reads `botCreateOffer` only; it would drop the agent and make a Codex bot.
    expect('botCreateOffer' in body).toBe(false)
    expect(body.text).toBe(
      'Builder suggests a new bot, Design critic: Reviews designs. It would run on Claude. Create it from New bot in Orca.'
    )
    const read = botCreateOfferOf(stored(body))
    expect(read?.proposal.agent).toBe('claude')
    const runs = botCreateOfferAgent(read!.proposal, proposer, { kind: 'ready' }, label, say)
    expect(
      proposalCreateParams(read!.proposal, runs!.agent, { templatePackages: true }).agent
    ).toBe('claude')
  })

  it('formats model and effort like the in-chat pill without repeating the agent name', () => {
    const withModelAndEffort = botCreateOfferAgent(
      { agent: 'claude', launch: { model: 'claude-opus-4-8', options: { effort: 'medium' } } },
      proposer,
      { kind: 'ready' },
      label,
      say
    )
    expect(withModelAndEffort).toMatchObject({
      text: 'Opus 4.8 Med',
      label: 'Runs on CLAUDE · Opus 4.8 Med'
    })
    const withCatalogModel = botCreateOfferAgent(
      { agent: 'codex', launch: { model: 'gpt-5.6-sol', options: { effort: 'high' } } },
      proposer,
      { kind: 'ready' },
      label,
      say
    )
    expect(withCatalogModel).toMatchObject({
      text: 'GPT-5.6 Sol High',
      label: 'Runs on CODEX · GPT-5.6 Sol High'
    })
    const withEffortOnly = botCreateOfferAgent(
      { agent: 'claude', launch: { options: { effort: 'medium' } } },
      proposer,
      { kind: 'ready' },
      label,
      say
    )
    expect(withEffortOnly).toMatchObject({
      text: 'CLAUDE · Med',
      label: 'Runs on CLAUDE · Med'
    })
  })

  it('is never swapped for another agent when the computer can’t run it', () => {
    const runs = botCreateOfferAgent(
      offer('grok').proposal,
      proposer,
      { kind: 'unavailable', reason: 'Not installed' },
      label,
      say
    )
    expect(runs).toMatchObject({ agent: 'grok', create: 'unavailable', label: 'Asks for GROK' })
    expect(runs?.warning).toBe('Asks for GROK · Not installed. Edit to pick an agent.')
    expect(
      botCreateOfferAgent(offer('grok').proposal, proposer, { kind: 'checking' }, label, say)
        ?.create
    ).toBe('checking')
  })

  it('is refused by the host when it names no bot agent', () => {
    const request = { callerSessionId: 's', name: 'Design critic', purpose: 'Reviews designs.' }
    expect(BotCreateOfferRequest.safeParse({ ...request, agent: 'claude' }).success).toBe(true)
    expect(BotCreateOfferRequest.safeParse({ ...request, agent: 'not-an-agent' }).success).toBe(
      false
    )
  })

  it('naming an agent this build can’t draw falls back to the line, never a card on another agent', () => {
    const newer = Object.assign(botCreateOfferBody(offer('claude'), 'Builder'), {
      botCreateOfferWithAgent: { ...offer(), proposal: { ...offer().proposal, agent: 'future' } }
    })
    expect(botCreateOfferOf(newer)).toBeNull()
  })
})

describe('a card that names no agent', () => {
  it('keeps the key and text every build reads, and makes the bot on its proposer’s agent', () => {
    const body = botCreateOfferBody(offer(), 'Builder')
    expect(Object.keys(body)).toContain('botCreateOffer')
    expect(body.text).toBe(
      'Builder suggests a new bot, Design critic: Reviews designs. Create it from New bot in Orca.'
    )
    const read = botCreateOfferOf(stored(body))
    expect(botCreateOfferAgent(read!.proposal, proposer, { kind: 'checking' }, label, say)).toEqual(
      {
        agent: 'codex',
        requested: false,
        create: 'ready',
        label: 'Runs on CODEX, like Builder',
        text: 'CODEX',
        warning: null
      }
    )
  })
})
