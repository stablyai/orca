import { describe, expect, it } from 'vitest'
import type { AutomationGoogleTrigger } from '#shared/automation-google-triggers'
import { gmailLabelIds, type NewMail } from './google-gmail-changes'
import { gmailRuleMatches, googleRuleTargets } from './google-trigger-match'

type GmailRule = Extract<AutomationGoogleTrigger, { source: 'gmail' }>

const rule = (from: string[]): GmailRule => ({
  id: 'on-mail',
  source: 'gmail',
  event: 'new_email',
  from
})

// senderVerified stands for Gmail's domain check passing; both sides share gmail.com, so it passes.
const mail = (from: string, extra: Partial<NewMail> = {}): NewMail => ({
  id: 'm1',
  threadId: 't1',
  labelIds: ['INBOX'],
  from,
  to: 'ada@acme.dev',
  cc: '',
  subject: 'Hi',
  snippet: '',
  at: 0,
  senderVerified: true,
  ...extra
})

const fromBoss = (from: string) => gmailRuleMatches(rule(['boss@gmail.com']), mail(from), null)

describe('Gmail from= rules match the real sender address', () => {
  it('ignores an address written in the display name', () => {
    expect(fromBoss('"boss@gmail.com" <attacker@gmail.com>')).toBe(false)
    expect(fromBoss('boss@gmail.com <attacker@gmail.com>')).toBe(false)
    expect(fromBoss('"Boss, <boss@gmail.com> @ HQ" <attacker@gmail.com>')).toBe(false)
    expect(fromBoss('"\\"boss@gmail.com\\" <x>" <attacker@gmail.com>')).toBe(false)
    expect(fromBoss('attacker@gmail.com (boss@gmail.com)')).toBe(false)
    expect(fromBoss('boss@gmail.com attacker@gmail.com')).toBe(false)
    expect(fromBoss('<attacker@gmail.com (><boss@gmail.com>)>')).toBe(false)
  })

  // Several From mailboxes have no single real sender for Gmail to verify, so none of them matches.
  it('never matches a From header with several addresses', () => {
    expect(fromBoss('boss@gmail.com, attacker@gmail.com')).toBe(false)
    expect(fromBoss('Boss <boss@gmail.com>, Other <other@gmail.com>')).toBe(false)
    expect(fromBoss('boss@gmail.com, "other"@gmail.com')).toBe(false)
    expect(fromBoss('boss@gmail.com, <attacker@gmail.com')).toBe(false)
    expect(fromBoss('boss@gmail.com, "attacker')).toBe(false)
  })

  it('reads @domain as everyone at that domain only', () => {
    const fromAcme = (from: string) => gmailRuleMatches(rule(['@acme.com']), mail(from), null)
    expect(fromAcme('Sam <sam@acme.com>')).toBe(true)
    expect(fromAcme('sam@evil-acme.com')).toBe(false)
    expect(fromAcme('"sam@acme.com" <attacker@gmail.com>')).toBe(false)
  })

  it('still needs Gmail to verify the sender', () => {
    expect(
      gmailRuleMatches(
        rule(['boss@gmail.com']),
        mail('boss@gmail.com', { senderVerified: false }),
        null
      )
    ).toBe(false)
  })
})

describe('Gmail subject= rules fold case variants', () => {
  it('matches Turkish, typographic, Greek final-sigma and decomposed variants', () => {
    const matches = (subject: string, subjectContains: string) =>
      gmailRuleMatches(
        { id: 'on-mail', source: 'gmail', event: 'new_email', subjectContains },
        mail('boss@gmail.com', { subject }),
        null
      )
    expect(matches('İstanbul invoice', 'istanbul')).toBe(true)
    expect(matches('Alex’s invoice', "alex's")).toBe(true)
    expect(matches('ΟΔΥΣΣΕΥΣ', 'οδυσσευσ')).toBe(true)
    expect(matches('Cafe\u0301 meeting', 'Café')).toBe(true)
    expect(matches('Other', 'istanbul')).toBe(false)
  })
})

describe('Gmail label= rules', () => {
  const unexpected = async (): Promise<never> => {
    throw new Error('Unexpected call')
  }

  it.each([
    [
      { id: 'Label_dotless', name: 'kır' },
      { id: 'Label_dotted', name: 'kir' }
    ],
    [
      { id: 'Label_dotted', name: 'kir' },
      { id: 'Label_dotless', name: 'kır' }
    ]
  ])('keep near-identical labels apart and still find a folded name', async (...labels) => {
    const all = [...labels, { id: 'Label_city', name: 'İstanbul' }]
    const ids = await gmailLabelIds({
      email: 'ada@acme.dev',
      get: async (_service, _url, read) => {
        const value = read({ labels: all })
        if (value === null) {
          throw new Error('Unexpected Gmail response shape')
        }
        return value
      },
      find: unexpected,
      send: unexpected,
      bytes: unexpected
    })
    const matches = (label: string, id: string) =>
      gmailRuleMatches(
        { id: 'on-mail', source: 'gmail', event: 'new_email', label },
        mail('boss@gmail.com', { labelIds: [id] }),
        ids
      )
    expect(matches('kır', 'Label_dotless')).toBe(true)
    expect(matches('kır', 'Label_dotted')).toBe(false)
    expect(matches('kir', 'Label_dotted')).toBe(true)
    expect(matches('kir', 'Label_dotless')).toBe(false)
    expect(matches('istanbul', 'Label_city')).toBe(true)
  })
})

describe('Gmail to= rules match real recipient addresses', () => {
  const toOps = (to: string) =>
    gmailRuleMatches(
      { id: 'on-mail', source: 'gmail', event: 'new_email', to: ['ops@acme.com'] },
      mail('boss@gmail.com', { to }),
      null
    )

  it('ignores addresses in display names and keeps every real one', () => {
    expect(toOps('"ops@acme.com" <ada@acme.dev>')).toBe(false)
    expect(toOps('"Lee, Kim" <lk@x.com>, Ops <OPS@acme.com>')).toBe(true)
  })
})

describe('a rule without an account listens on the default', () => {
  const automation = (account?: string): Parameters<typeof googleRuleTargets>[0][number] => ({
    id: 'a1',
    enabled: true,
    bot: { botId: 'b1', runsIn: 'new', resultsTo: 'chat' },
    on: [{ ...rule([]), ...(account ? { account } : {}) }]
  })
  const listens = (
    account: string | undefined,
    connected: string[],
    defaultAccount: string | null
  ) =>
    googleRuleTargets([automation(account)], [{ id: 'b1', google: true }], connected, {
      email: defaultAccount
    }).map((target) => target.account)

  it('listens nowhere while the default is signed out, rather than on another account', () => {
    expect(listens(undefined, ['a@x.com'], 'b@x.com')).toEqual([])
  })
})
