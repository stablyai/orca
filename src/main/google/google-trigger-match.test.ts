import { describe, expect, it } from 'vitest'
import type { AutomationGoogleTrigger } from '#shared/automation-google-triggers'
import type { NewMail } from './google-gmail-changes'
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
    expect(
      gmailRuleMatches(
        { id: 'on-mail', source: 'gmail', event: 'new_email', label: 'İstanbul' },
        mail('boss@gmail.com', { labelIds: ['Label_1'] }),
        new Map([['istanbul', 'Label_1']])
      )
    ).toBe(true)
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
