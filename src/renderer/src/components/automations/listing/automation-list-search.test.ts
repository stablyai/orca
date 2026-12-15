import { describe, expect, it } from 'vitest'
import {
  buildAutomationListSearchRows,
  matchAutomationListSearchRowKeys
} from './automation-list-search-rows'

// macOS stores this decomposed (u + U+0308); the query below is composed (U+00FC).
const NFD_NAME = 'münchen'
const NFC_NAME = 'münchen'

function matches(project: string, query: string, workspace = ''): boolean {
  const rows = buildAutomationListSearchRows([
    {
      key: 'row',
      fields: {
        name: 'nightly',
        project,
        workspace,
        agent: 'claude',
        host: 'local',
        prompt: 'run the tests'
      }
    }
  ])
  return matchAutomationListSearchRowKeys(rows, query).length === 1
}

describe('matchAutomationListSearchRowKeys', () => {
  it('finds a project path stored decomposed (NFD) from a composed query', () => {
    expect(matches(`/Users/me/${NFD_NAME}-service`, `${NFC_NAME}-service`)).toBe(true)
  })

  it('finds a workspace name stored decomposed (NFD) from a composed query', () => {
    expect(matches('/Users/me/orca', `${NFC_NAME}-workspace`, `${NFD_NAME}-workspace`)).toBe(true)
  })

  it('still finds a decomposed name from its ASCII base letters', () => {
    expect(matches('/Users/me/Café', 'cafe')).toBe(true)
  })

  it('still matches plain ASCII substrings and rejects misses', () => {
    expect(matches('/Users/me/orca', 'orca')).toBe(true)
    expect(matches('/Users/me/orca', 'zzz')).toBe(false)
  })
})
