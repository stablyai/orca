import { describe, expect, it } from 'vitest'
import type { BotMember } from '../../../src/shared/bot-types'
import type { Translate } from '../i18n/mobile-i18n'
import { faceName, whoCanAskName, whoCanAskNameParts } from './who-can-ask-name'
import { phonePersonSentenceParts } from './phone-person-suffixes'

const fill = (text: string, values?: unknown): string => {
  const entries =
    typeof values === 'object' && values !== null ? new Map(Object.entries(values)) : null
  return text.replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
    entries?.has(name) ? String(entries.get(name)) : match
  )
}
const translator =
  (table: Record<string, string>): Translate =>
  (key, fallback, options) =>
    fill(table[key] ?? fallback, options)
const english = translator({})
const russian = translator({
  'bots.people.guestSuffix': ' (гость)',
  'bots.people.externalSuffix': ' (внешний)'
})

const member = (fields: Partial<BotMember>): BotMember => ({ id: 'U1', name: '', ...fields })

describe('whoCanAskName', () => {
  it('keeps #48052’s app path: the "(app)" Slack adds is dropped, nothing is added', () => {
    const app = member({ name: 'Deploy Bot (app)', kind: 'app' })
    expect(whoCanAskName(app, russian)).toBe('Deploy Bot')
    expect(whoCanAskName(member({ name: '(app)', kind: 'app' }), russian)).toBe('(app)')
    expect(faceName(app)).toBe('Deploy Bot')
  })

  it('words a guest’s or external person’s label in the phone’s language', () => {
    const kelvin = member({ name: 'Kelvin (guest)', standing: 'guest', plainName: 'Kelvin' })
    expect(whoCanAskName(kelvin, russian)).toBe('Kelvin (гость)')
    expect(whoCanAskName(kelvin, english)).toBe('Kelvin (guest)')
    expect(
      whoCanAskName(
        member({ name: 'Ana (external)', standing: 'external', plainName: 'Ana' }),
        russian
      )
    ).toBe('Ana (внешний)')
  })

  it('shows a person saved before standing, or with half of it, as stored', () => {
    expect(whoCanAskName(member({ name: 'Kelvin (guest)' }), russian)).toBe('Kelvin (guest)')
    expect(whoCanAskName(member({ name: 'Kelvin (guest)', standing: 'guest' }), russian)).toBe(
      'Kelvin (guest)'
    )
    expect(whoCanAskName(member({ name: '' }), russian)).toBe('U1')
  })

  it('takes a face’s initials from the plain name, never a label', () => {
    expect(
      faceName(member({ name: 'Kelvin (guest)', standing: 'guest', plainName: 'Kelvin' }))
    ).toBe('Kelvin')
    expect(faceName(member({ name: 'Kelvin (guest)' }))).toBe('Kelvin (guest)')
  })
})

describe('one-line parts', () => {
  it('keeps the label whole and lets only the name shorten', () => {
    const kelvin = member({ name: 'Kelvin (guest)', standing: 'guest', plainName: 'Kelvin' })
    expect(whoCanAskNameParts(kelvin, russian)).toEqual({ name: 'Kelvin', label: ' (гость)' })
    expect(whoCanAskNameParts(member({ name: 'Deploy Bot (app)', kind: 'app' }), russian)).toEqual({
      name: 'Deploy Bot',
      label: ''
    })
  })

  it('splits a sentence that starts with the name, and leaves other word orders whole', () => {
    const kelvin = member({ name: 'Kelvin (guest)', standing: 'guest', plainName: 'Kelvin' })
    expect(phonePersonSentenceParts((p) => `${p} просит доступ`, russian, kelvin)).toEqual({
      name: 'Kelvin',
      label: ' (гость)',
      tail: ' просит доступ'
    })
    // An ordinary member has no label; the sentence's words still shorten before the name.
    expect(
      phonePersonSentenceParts((p) => `${p} просит доступ`, russian, member({ name: 'Dana' }))
    ).toEqual({ name: 'Dana', label: '', tail: ' просит доступ' })
    expect(phonePersonSentenceParts((p) => `Access for ${p}`, russian, kelvin)).toBeNull()
  })
})
