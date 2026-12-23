import { describe, expect, it } from 'vitest'
import {
  customPickerValue,
  filterPullRequestPickerOptions,
  getPullRequestPickerQueryState,
  type PickerOption
} from './PRFilterPickers'

describe('filterPullRequestPickerOptions', () => {
  it('finds a display name stored decomposed (NFD) when it is typed composed', () => {
    const options: PickerOption[] = [
      { key: 'hubot', primary: 'hubot', secondary: 'José Álvarez'.normalize('NFD') }
    ]
    const matches = filterPullRequestPickerOptions(options, 'José')
    expect(matches.map((option) => option.key)).toEqual(['hubot'])
  })

  it('finds a display name stored composed when it is typed decomposed', () => {
    const options: PickerOption[] = [{ key: 'hubot', primary: 'hubot', secondary: 'José Álvarez' }]
    const matches = filterPullRequestPickerOptions(options, 'José'.normalize('NFD'))
    expect(matches.map((option) => option.key)).toEqual(['hubot'])
  })

  it('still finds a decomposed (NFD) name from a plain ASCII query', () => {
    const options: PickerOption[] = [
      { key: 'barista', primary: 'barista', secondary: 'Café Owner'.normalize('NFD') }
    ]
    expect(filterPullRequestPickerOptions(options, 'cafe').map((option) => option.key)).toEqual([
      'barista'
    ])
  })

  it('keeps the plain substring match and skips non-matches', () => {
    const options: PickerOption[] = [
      { key: 'hubot', primary: 'hubot', secondary: 'José Álvarez' },
      { key: 'octocat', primary: 'octocat' }
    ]
    expect(filterPullRequestPickerOptions(options, 'OCTO').map((option) => option.key)).toEqual([
      'octocat'
    ])
    expect(filterPullRequestPickerOptions(options, 'nobody')).toEqual([])
  })

  it('finds a login typed with a leading @ only in login pickers', () => {
    const options: PickerOption[] = [
      { key: 'octocat', primary: 'octocat' },
      { key: '@me', primary: '@me' }
    ]
    expect(
      filterPullRequestPickerOptions(options, '@octocat', true).map((option) => option.key)
    ).toEqual(['octocat'])
    expect(filterPullRequestPickerOptions(options, '@octocat')).toEqual([])
  })

  it('keeps @me as the signed-in-user alias in login pickers', () => {
    const options: PickerOption[] = [
      { key: '@me', primary: '@me' },
      { key: 'me', primary: 'me' },
      { key: 'octocat', primary: 'octocat' }
    ]
    for (const query of ['@me', ' @ME ']) {
      const filtered = filterPullRequestPickerOptions(options, query, true)
      expect(filtered.map((option) => option.key)).toEqual(['@me'])
      expect(
        customPickerValue(filtered, getPullRequestPickerQueryState(query, true), true)
      ).toBeNull()
    }
  })
})
