import { describe, expect, it } from 'vitest'
import { getSettingsSearchTitleMatchRanges } from '../navigation/settings-search-results'
import { scoreSettingsSearch, type SettingsSearchEntry } from './settings-search'

function scoreEntry(query: string, entry: SettingsSearchEntry): number {
  return scoreSettingsSearch(query, entry, { firstEntryIsPane: false })
}

describe('settings search all-words fallback', () => {
  it('matches every query word within one entry and ranks below whole-query hits', () => {
    const localized = {
      title: 'GitHub Copilot 用量',
      keywords: ['github', 'copilot', '用量', 'usage']
    }

    expect(scoreEntry('GitHub Copilot usage', localized)).toBe(100)
    // A pane entry reached only through the fallback must not take pane-title rank.
    expect(scoreSettingsSearch('GitHub Copilot usage', localized)).toBe(100)
    const laterWholeQueryHit = { title: 'xx github copilot usage xx' }
    expect(scoreSettingsSearch('GitHub Copilot usage', [localized, laterWholeQueryHit])).toBe(600)
    expect(
      scoreSettingsSearch('github balance', [
        { title: 'a', keywords: ['github'] },
        { title: 'b', keywords: ['balance'] }
      ])
    ).toBe(0)
    expect(getSettingsSearchTitleMatchRanges(localized.title, 'GitHub Copilot usage')).toEqual([])
  })

  it('requires short words to match whole words and longer words to prefix one', () => {
    const optional = { title: 'Optional', keywords: ['status bar'] }
    expect(scoreEntry('on us', optional)).toBe(0)
    expect(scoreEntry('a us', optional)).toBe(0)
    expect(scoreEntry('credits ai', { title: 'AI credits' })).toBe(100)
    expect(scoreEntry('github copil', { title: 'Copilot', keywords: ['github'] })).toBe(100)
    expect(scoreEntry('github copil', { title: 'Copilot' })).toBe(0)
    const version = { title: 'Version', keywords: ['1234'] }
    expect(scoreEntry('version 12', version)).toBe(0)
    expect(scoreEntry('version 123', version)).toBe(100)
  })

  it('splits words on punctuation, any whitespace, and unspaced-script boundaries', () => {
    expect(scoreEntry('ai-credits', { title: 'AI credits' })).toBe(100)
    expect(scoreEntry("don't", { title: 'Don T settings' })).toBe(100)
    expect(scoreEntry('Claude　使用量', { title: 'Claude 使用量' })).toBe(100)
    expect(scoreEntry('Claude\t使用量', { title: 'Claude 使用量' })).toBe(100)
    expect(scoreEntry('İD lookup', { title: 'Lookup', keywords: ['id'] })).toBe(100)
    expect(scoreEntry('ai额度', { title: 'AI', keywords: ['额度'] })).toBe(100)
    expect(scoreEntry('アカウント残高 x', { title: 'アカウント残高', keywords: ['x'] })).toBe(100)
    expect(scoreEntry('lımit x', { title: 'Limit', keywords: ['x'] })).toBe(0)
    expect(scoreEntry('café x', { title: 'Cafe', keywords: ['x'] })).toBe(0)
  })

  it('keeps combining marks and variation selectors attached across script boundaries', () => {
    expect(scoreSettingsSearch('漢\uFE00', { title: '漢', keywords: ['仮\uFE00'] })).toBe(0)
    expect(scoreEntry('漢\uFE00ai', { title: '漢', keywords: ['仮\uFE00', 'ai'] })).toBe(0)
    expect(scoreEntry('漢\uFE00ai', { title: '漢\uFE00', keywords: ['ai'] })).toBe(100)
    expect(scoreEntry('e\u0301额度', { title: 'e\u0301', keywords: ['额度'] })).toBe(100)
  })

  it('caps the fallback at eight distinct words without capping whole-query matches', () => {
    const entry = {
      title: 't',
      keywords: ['alpha', 'bravo', 'charlie', 'delta', 'echo', 'foxtrot', 'golf', 'hotel', 'india']
    }
    const eightWords = 'alpha bravo charlie delta echo foxtrot golf hotel'
    expect(scoreEntry(eightWords, entry)).toBe(100)
    expect(scoreEntry(`${eightWords} india`, entry)).toBe(0)
    expect(scoreEntry('usage usage', { title: 'x', keywords: ['usage'] })).toBe(100)
    const sentence = 'one two three four five six seven eight nine ten eleven twelve'
    expect(scoreEntry(sentence, { title: 'x', description: sentence })).toBe(500)
  })
})
