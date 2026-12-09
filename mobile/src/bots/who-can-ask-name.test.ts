import { describe, expect, it } from 'vitest'
import type { BotMember } from '../../../src/shared/bot-types'
import type { Translate } from '../i18n/mobile-i18n'
import { faceName, whoCanAskName } from './who-can-ask-name'

const fill = (text: string, values?: object) =>
  text.replace(/\{\{(\w+)\}\}/g, (match, name: string) =>
    values && name in values ? String((values as Record<string, unknown>)[name]) : match
  )
const translator =
  (table: Record<string, string>): Translate =>
  (key, fallback, options) =>
    fill(table[key] ?? fallback, options as object | undefined)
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
