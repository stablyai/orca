import { describe, expect, it } from 'vitest'
import {
  claudeAccountChipName,
  claudeSystemDefaultChipName
} from './native-chat-claude-account-chip-text'

const shown = (text: { lead: string; tail: string }): string => `${text.lead}${text.tail}`
const withAccount = (account: string): string => `System default · ${account}`

describe('claudeAccountChipName', () => {
  it("shows a saved account's own label, but not a label that holds an email", () => {
    expect(
      claudeAccountChipName({
        accountId: 'a',
        email: 'name@company-a.test',
        displayName: 'work'
      })
    ).toEqual({ lead: 'work', tail: '' })
    expect(
      claudeAccountChipName({
        accountId: 'a',
        email: 'name@company-a.test',
        displayName: 'Team name@company-a.test'
      })
    ).toEqual({ lead: 'name', tail: '@company-a.test' })
  })

  it('keeps the domain of an email-like label visible, so same-name accounts differ', () => {
    // A label that is or holds an email reads like one; the chip shows the sign-in email instead.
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
    ).toEqual({ lead: 'a.very.long.l…', tail: '@team-a.test' })
  })

  it('shortens a long domain in its middle, keeping its first label and its ending', () => {
    const text = claudeAccountChipName({
      accountId: 'a',
      email: 'name@company-a.subsidiary.example.test'
    })
    expect(text.tail).toBe('@company-a.su…ple.test')
    expect(shown(text)).not.toBe(
      shown(
        claudeAccountChipName({
          accountId: 'b',
          email: 'name@company-b.subsidiary.example.test'
        })
      )
    )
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
    // Covering no saved account, it is plain System default.
    expect(claudeSystemDefaultChipName('System default', undefined, withAccount)).toEqual({
      lead: 'System default',
      tail: ''
    })
  })
})
