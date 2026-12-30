import { describe, expect, it } from 'vitest'
import { ConnectorHelloRequestSchema } from './hello-messages.js'
import { matchesTrigger, type ConnectorTrigger } from './trigger-messages.js'

const rule: ConnectorTrigger = {
  id: 't1',
  automationId: 'auto-1',
  botId: 'bot-1',
  source: 'slack',
  event: 'mentioned',
  graceMinutes: 720
}
const event = {
  source: 'slack',
  event: 'mentioned',
  actorId: 'U0MEMBER',
  in: 'C0INFRA',
  text: 'Deploys are FAILING'
} as const
const bot = { ownerUserId: 'U0OWNER', members: ['U0MEMBER'], botUserId: 'U0BOT' }

const hello = {
  v: 1,
  contract: 1,
  orcaVersion: '1.4.230',
  platform: 'darwin',
  runtime: 'desktop',
  hostName: 'mac',
  promptKinds: [],
  features: ['trigger'],
  sources: ['slack']
}

describe('matchesTrigger', () => {
  it('matches source and event, then each filter the rule sets', () => {
    expect(matchesTrigger(rule, event, bot)).toBe(true)
    expect(matchesTrigger(rule, { ...event, event: 'message' }, bot)).toBe(false)
    expect(matchesTrigger(rule, { ...event, source: 'linear' }, bot)).toBe(false)
    expect(matchesTrigger({ ...rule, in: ['C0ENG', 'C0INFRA'] }, event, bot)).toBe(true)
    expect(matchesTrigger({ ...rule, in: ['C0ENG'] }, event, bot)).toBe(false)
    expect(matchesTrigger({ ...rule, textContains: 'deploys are failing' }, event, bot)).toBe(true)
    expect(matchesTrigger({ ...rule, textContains: 'rollback' }, event, bot)).toBe(false)
    expect(matchesTrigger({ ...rule, subject: 'acme/web#482' }, event, bot)).toBe(false)
    expect(
      matchesTrigger(
        { ...rule, subject: 'acme/web#482' },
        { ...event, subject: 'acme/web#482' },
        bot
      )
    ).toBe(true)
    // A name's case doesn't matter, as on GitHub.
    expect(
      matchesTrigger(
        { ...rule, in: ['acme/web'], subject: 'acme/web#482' },
        { ...event, in: 'Acme/Web', subject: 'Acme/Web#482' },
        bot
      )
    ).toBe(true)
  })

  it('matches a workspace ref anywhere in that workspace, and nowhere else', () => {
    const linear = {
      ...event,
      source: 'linear',
      in: 'ENG',
      inRef: 'linear:org-1:team:team-eng'
    } as const
    const anywhere: ConnectorTrigger = { ...rule, source: 'linear', in: ['linear:org-1:workspace'] }
    expect(matchesTrigger(anywhere, linear, bot)).toBe(true)
    // A comment whose team the source didn't read still names its workspace.
    expect(matchesTrigger(anywhere, { ...linear, inRef: 'linear:org-1:workspace' }, bot)).toBe(true)
    expect(matchesTrigger(anywhere, { ...linear, inRef: 'linear:org-2:team:team-eng' }, bot)).toBe(
      false
    )
    expect(matchesTrigger(anywhere, { ...linear, inRef: 'slack:org-1:C0INFRA' }, bot)).toBe(false)
    // A team ref doesn't match an event that names only its workspace.
    const team: ConnectorTrigger = { ...rule, source: 'linear', in: ['linear:org-1:team:team-eng'] }
    expect(matchesTrigger(team, { ...linear, inRef: 'linear:org-1:workspace' }, bot)).toBe(false)
    const slack = { ...event, inRef: 'slack:T1:C0INFRA' }
    expect(matchesTrigger({ ...rule, in: ['slack:T1:workspace'] }, slack, bot)).toBe(true)
    expect(matchesTrigger({ ...rule, in: ['slack:T2:workspace'] }, slack, bot)).toBe(false)
  })

  it('starts for anyone but the bot itself, as Who can ask gates only asking it', () => {
    expect(matchesTrigger(rule, { ...event, actorId: 'U0OWNER' }, bot)).toBe(true)
    expect(matchesTrigger(rule, { ...event, actorId: 'U0STRANGER' }, bot)).toBe(true)
    expect(matchesTrigger(rule, { ...event, actorId: 'U0BOT' }, bot)).toBe(false)
  })

  it('never starts for the people a rule excepts, beside or without from', () => {
    const exceptCi = { ...rule, exceptFrom: ['U0CI'] }
    expect(matchesTrigger(exceptCi, { ...event, actorId: 'U0CI' }, bot)).toBe(false)
    expect(matchesTrigger(exceptCi, { ...event, actorId: 'U0DANA' }, bot)).toBe(true)
    const danaNotCi = { ...rule, from: ['U0DANA', 'U0CI'], exceptFrom: ['U0CI'] }
    expect(matchesTrigger(danaNotCi, { ...event, actorId: 'U0DANA' }, bot)).toBe(true)
    expect(matchesTrigger(danaNotCi, { ...event, actorId: 'U0CI' }, bot)).toBe(false)
    expect(matchesTrigger(danaNotCi, { ...event, actorId: 'U0SAM' }, bot)).toBe(false)
  })

  it("takes the owner's own events only for a rule that says so, beside the people it names", () => {
    const github = { ...event, source: 'github', event: 'pr_opened' } as const
    const mine: ConnectorTrigger = {
      ...rule,
      source: 'github',
      event: 'pr_opened',
      fromOwner: true
    }
    expect(matchesTrigger(mine, { ...github, actorId: 'U0OWNER' }, bot)).toBe(true)
    expect(matchesTrigger(mine, { ...github, actorId: 'U0DANA' }, bot)).toBe(false)
    const withDana = { ...mine, from: ['U0DANA'] }
    expect(matchesTrigger(withDana, { ...github, actorId: 'U0OWNER' }, bot)).toBe(true)
    expect(matchesTrigger(withDana, { ...github, actorId: 'U0DANA' }, bot)).toBe(true)
    expect(matchesTrigger(withDana, { ...github, actorId: 'U0SAM' }, bot)).toBe(false)
    // Without it, a rule naming people leaves the owner out, as before.
    expect(
      matchesTrigger({ ...rule, from: ['U0DANA'] }, { ...event, actorId: 'U0OWNER' }, bot)
    ).toBe(false)
    // Never the bot itself.
    expect(
      matchesTrigger(mine, { ...github, actorId: 'U0BOT' }, { ...bot, ownerUserId: 'U0BOT' })
    ).toBe(false)
  })
})

describe('hello triggers', () => {
  it('drops rules this cloud cannot read and keeps the rest of the hello', () => {
    const parsed = ConnectorHelloRequestSchema.parse({
      ...hello,
      triggers: [rule, { ...rule, id: 't2', source: 'pigeon-post' }, { id: 't3' }]
    })
    expect(parsed.triggers).toEqual([rule])
  })

  it('keeps a rule about a channel in Teams', () => {
    const inTeams = { ...rule, source: 'teams' }
    const parsed = ConnectorHelloRequestSchema.parse({ ...hello, triggers: [inTeams] })
    expect(parsed.triggers).toEqual([inTeams])
  })
})
