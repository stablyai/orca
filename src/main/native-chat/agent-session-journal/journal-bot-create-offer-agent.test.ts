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
  botCreateOfferAgent,
  botCreateOfferLaunchLine
} from '../../../shared/bots/bot-create-offer-view'
import { newBotRecord } from '../../bots/bot-new-record'
import { botStartOptions } from '../../bots/bot-start-options'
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
        warning: null
      }
    )
    expect(
      proposalCreateParams(read!.proposal, 'codex', { templatePackages: true })
    ).not.toHaveProperty('launch')
  })
})

describe('a card with model and effort launch settings', () => {
  const launchOffer = {
    botId: 'proposer',
    offerId: 'offer-launch',
    proposal: {
      name: 'Design critic',
      purpose: 'Reviews designs.',
      agent: 'claude' as const,
      launch: { model: 'sonnet', options: { effort: 'high' } }
    },
    offeredAt: 1
  }

  it('uses a launch-only envelope so older clients cannot drop launch, and persists through bot creation into initial chat options', () => {
    const body = botCreateOfferBody(launchOffer, 'Builder')
    expect('botCreateOffer' in body).toBe(false)
    expect('botCreateOfferWithAgent' in body).toBe(false)
    expect('botCreateOfferWithLaunch' in body).toBe(true)
    expect(body.text).toBe(
      'Builder suggests a new bot, Design critic: Reviews designs. It would run on Claude (Sonnet, High effort). Create it from New bot in Orca.'
    )

    const read = botCreateOfferOf(stored(body))
    expect(read?.proposal.launch).toEqual({ model: 'sonnet', options: { effort: 'high' } })
    expect(botCreateOfferLaunchLine(read!.proposal, proposer.agent, say)).toBe(
      'Model: Sonnet · High effort'
    )

    const createParams = proposalCreateParams(read!.proposal, 'claude', { templatePackages: true })
    expect(createParams.launch).toEqual({ model: 'sonnet', options: { effort: 'high' } })

    const created = newBotRecord(createParams, 1)
    expect(created.launch).toEqual({ model: 'sonnet', options: { effort: 'high' } })
    expect(botStartOptions(() => undefined, created, false)).toEqual({
      model: 'sonnet',
      effort: 'high'
    })
  })

  it('drops proposal launch when switching to another agent or when caller owns launch', () => {
    expect(
      proposalCreateParams(launchOffer.proposal, 'codex', { templatePackages: true })
    ).not.toHaveProperty('launch')
    expect(
      proposalCreateParams(launchOffer.proposal, 'claude', {
        templatePackages: true,
        omitProposalLaunch: true
      })
    ).not.toHaveProperty('launch')
  })

  it('preserves launch for an inherited agent and drops it when switching away from the proposer agent', () => {
    const inherited = {
      name: 'Design critic',
      purpose: 'Reviews designs.',
      launch: { model: 'sonnet', options: { effort: 'high' } }
    }
    expect(
      proposalCreateParams(inherited, 'claude', {
        templatePackages: true,
        proposalAgent: 'claude'
      }).launch
    ).toEqual({ model: 'sonnet', options: { effort: 'high' } })
    expect(
      proposalCreateParams(inherited, 'codex', {
        templatePackages: true,
        proposalAgent: 'claude'
      })
    ).not.toHaveProperty('launch')
    // Fail closed when neither proposal.agent nor target.proposalAgent identifies the owning agent.
    expect(
      proposalCreateParams(inherited, 'claude', { templatePackages: true })
    ).not.toHaveProperty('launch')
  })

  it('rejects invalid launch requests in BotCreateOfferRequest', () => {
    const base = { callerSessionId: 's', name: 'Design critic', purpose: 'Reviews designs.' }
    expect(BotCreateOfferRequest.safeParse({ ...base, launch: {} }).success).toBe(false)
    expect(
      BotCreateOfferRequest.safeParse({ ...base, launch: { options: { effort: 'high' } } }).success
    ).toBe(false)
    expect(
      BotCreateOfferRequest.safeParse({
        ...base,
        agent: 'claude',
        launch: { model: 'sonnet', options: { fastMode: 'true' } }
      }).success
    ).toBe(false)
    expect(
      BotCreateOfferRequest.safeParse({
        ...base,
        agent: 'claude',
        launch: { model: ' sonnet ' }
      }).success
    ).toBe(false)
    expect(
      BotCreateOfferRequest.safeParse({
        ...base,
        agent: 'claude',
        launch: { model: 'sonnet', options: { effort: ' high ' } }
      }).success
    ).toBe(false)
    expect(
      BotCreateOfferRequest.safeParse({
        ...base,
        agent: 'claude',
        launch: { model: 'haiku', options: { effort: 'high' } }
      }).success
    ).toBe(false)
    expect(
      BotCreateOfferRequest.safeParse({
        ...base,
        agent: 'claude',
        launch: { model: 'sonnet', options: { effort: 'high' } }
      }).success
    ).toBe(true)
  })
})
