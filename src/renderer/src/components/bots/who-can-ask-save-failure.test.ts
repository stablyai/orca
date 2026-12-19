import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import type { BotMember } from '../../../../shared/bot-types'
import { saveFailureMessage, type SaveFailure } from './who-can-ask-save-failure'

// Two languages as a translator sees them; a missing key falls back to English, as translate() does.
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
const german = translator({
  'bots.whoCanAsk.addFailed': '{{names}} konnte nicht hinzugefügt werden.',
  'bots.whoCanAsk.removeFailed': 'Die hinzugefügten Personen konnten nicht entfernt werden.',
  'bots.whoCanAsk.fullBot':
    'Niemand wurde hinzugefügt: Mit {{names}} würde das Limit von {{count}} Personen pro Bot überschritten.',
  'bots.people.guestSuffix': ' (Gast)',
  'bots.people.externalSuffix': ' (extern)'
})

const dana: BotMember = { id: 'U1', name: 'Dana' }
const unnamed: BotMember = { id: 'U2', name: '' }

describe('saveFailureMessage', () => {
  it('words the same failure in whichever language is shown now', () => {
    const failure: SaveFailure = { kind: 'add', people: [dana, unnamed] }
    expect(saveFailureMessage(failure, english)).toBe('Couldn’t add Dana, U2.')
    expect(saveFailureMessage(failure, german)).toBe('Dana, U2 konnte nicht hinzugefügt werden.')
  })

  it('words a full list from its data, with its names and limit', () => {
    const failure: SaveFailure = {
      kind: 'full',
      full: { scope: 'bot', limit: 50, names: ['Dana', 'Kai'] }
    }
    expect(saveFailureMessage(failure, english)).toBe(
      'Nobody was added: Dana, Kai would go past the 50 people a bot can have.'
    )
    expect(saveFailureMessage(failure, german)).toBe(
      'Niemand wurde hinzugefügt: Mit Dana, Kai würde das Limit von 50 Personen pro Bot überschritten.'
    )
    expect(
      saveFailureMessage({ kind: 'full', full: { ...failure.full, scope: 'workspace' } }, english)
    ).toBe('Nobody was added: Dana, Kai would go past the 50 people this workspace can have.')
  })

  it('words Keep only me’s failure', () => {
    expect(saveFailureMessage({ kind: 'remove' }, german)).toBe(
      'Die hinzugefügten Personen konnten nicht entfernt werden.'
    )
  })
})

describe('saveFailureMessage with people a newer host names apart', () => {
  const people: BotMember[] = [
    { id: 'U1', name: 'Kelvin (guest)', standing: 'guest', plainName: 'Kelvin' },
    { id: 'U2', name: 'Ana (external)', standing: 'external', plainName: 'Ana' },
    { id: 'U3', name: 'Dana' }
  ]

  it('words each refused person’s standing in the language shown now', () => {
    const failure: SaveFailure = {
      kind: 'full',
      full: { scope: 'bot', limit: 50, names: people.map((p) => p.name), people }
    }
    expect(saveFailureMessage(failure, german)).toBe(
      'Niemand wurde hinzugefügt: Mit Kelvin (Gast), Ana (extern), Dana würde das Limit von 50 Personen pro Bot überschritten.'
    )
    expect(saveFailureMessage(failure, english)).toBe(
      'Nobody was added: Kelvin (guest), Ana (external), Dana would go past the 50 people a bot can have.'
    )
  })

  it('shows an older host’s labelled names as they came', () => {
    const failure: SaveFailure = {
      kind: 'full',
      full: { scope: 'bot', limit: 50, names: ['Kelvin (guest)'] }
    }
    expect(saveFailureMessage(failure, german)).toBe(
      'Niemand wurde hinzugefügt: Mit Kelvin (guest) würde das Limit von 50 Personen pro Bot überschritten.'
    )
  })

  it('words a failed add’s people the same way', () => {
    const failure: SaveFailure = { kind: 'add', people: [people[0]] }
    expect(saveFailureMessage(failure, german)).toBe(
      'Kelvin (Gast) konnte nicht hinzugefügt werden.'
    )
  })
})
