import { describe, expect, it } from 'vitest'
import {
  claudeAccountChipName,
  claudeSystemDefaultChipName
} from './native-chat-claude-account-chip-text'

const shown = (text: { lead: string; tail: string }): string => `${text.lead}${text.tail}`
const withAccount = (account: string): string => `System default · ${account}`

describe('claudeAccountChipName', () => {
  it("shows a saved account's own short label, but not one that holds an email or is long", () => {
    const email = 'name@company-a.test'
    expect(claudeAccountChipName({ accountId: 'a', email, displayName: 'work' })).toEqual({
      lead: 'work',
      tail: ''
    })
    // An @ alone doesn't make a label an email.
    expect(claudeAccountChipName({ accountId: 'a', email, displayName: 'Deploy@@Prod' })).toEqual({
      lead: 'Deploy@@Prod',
      tail: ''
    })
    const emailText = { lead: 'name', tail: '@company-a.test' }
    expect(
      claudeAccountChipName({ accountId: 'a', email, displayName: 'Team name@company-a.test' })
    ).toEqual(emailText)
    // Two long labels would clip to the same start.
    expect(
      claudeAccountChipName({
        accountId: 'a',
        email,
        displayName: 'Engineering platform team West'
      })
    ).toEqual(emailText)
  })

  it('keeps the domain of an email-like label visible, so same-name accounts differ', () => {
    const a = claudeAccountChipName({
      accountId: 'a',
      email: 'name@company-a.test',
      displayName: "name@company-a.test's Organization"
    })
    const b = claudeAccountChipName({
      accountId: 'b',
      email: 'name@company-b.test',
      displayName: 'name@company-b.test'
    })
    expect(a).toEqual({ lead: 'name', tail: '@company-a.test' })
    expect(b).toEqual({ lead: 'name', tail: '@company-b.test' })
  })

  it('without a label, shows the email and shortens its local part, never its domain', () => {
    expect(claudeAccountChipName({ accountId: 'a', email: 'first.last@company-a.test' })).toEqual({
      lead: 'first.last',
      tail: '@company-a.test'
    })
    expect(
      claudeAccountChipName({ accountId: 'a', email: 'a.very.long.local.part@team-a.test' })
    ).toEqual({ lead: 'a.very.long.local…', tail: '@team-a.test' })
    // A cut never splits a character made of two UTF-16 units.
    expect(
      claudeAccountChipName({ accountId: 'a', email: '𝒶𝒷𝒸𝒹𝑒𝒻𝑔𝒽𝒾𝒿𝓀𝓁𝓂𝓃𝑜𝓅𝓆𝓇𝓈𝓉@team-a.test' }).lead
    ).toBe('𝒶𝒷𝒸𝒹𝑒𝒻𝑔𝒽𝒾𝒿𝓀𝓁𝓂𝓃𝑜𝓅𝓆…')
  })

  it('cuts a long domain in its middle, keeping its start and end, so two still differ', () => {
    const pairs = [
      ['name@engineering-a.verylong.example.test', 'name@engineering-b.verylong.example.test'],
      ['name@auth.west.longexample.test', 'name@auth.east.longexample.test'],
      ['name@west.customeridentityplatforma.test', 'name@west.customeridentityplatformb.test']
    ]
    for (const [a, b] of pairs) {
      const textA = claudeAccountChipName({ accountId: 'a', email: a })
      expect(textA.tail.length).toBeLessThanOrEqual(29)
      expect(shown(textA)).not.toBe(shown(claudeAccountChipName({ accountId: 'b', email: b })))
    }
    expect(
      claudeAccountChipName({ accountId: 'a', email: 'name@engineering-a.verylong.example.test' })
        .tail
    ).toBe('@engineering-a.….example.test')
  })
})

describe('claudeSystemDefaultChipName', () => {
  it("prefixes the covered account's label, or its email with the domain kept visible", () => {
    expect(
      claudeSystemDefaultChipName(
        'System default',
        { accountId: 'a', email: 'name@company-a.test', displayName: 'work' },
        withAccount
      )
    ).toEqual({ lead: 'System default · work', tail: '' })
    expect(
      claudeSystemDefaultChipName(
        'System default',
        { accountId: 'a', email: 'name@company-a.test' },
        withAccount
      )
    ).toEqual({ lead: 'System default · name', tail: '@company-a.test' })
    // A translation that puts the account first keeps the whole text in order.
    expect(
      claudeSystemDefaultChipName(
        'System default',
        { accountId: 'a', email: 'name@company-a.test' },
        (account) => `${account} (System default)`
      )
    ).toEqual({ lead: 'name@company-a.test (System default)', tail: '' })
    // Covering no saved account, it is plain System default.
    expect(claudeSystemDefaultChipName('System default', undefined, withAccount)).toEqual({
      lead: 'System default',
      tail: ''
    })
  })
})
