import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { collectLocalizationKeyReferences } from '../catalog-validation/verify-localization-catalog.mjs'
import { collectSearchKeywordReferences } from '../catalog-validation/verify-localization-catalog-search-keywords.mjs'
import { compareExtraction } from './verify-localization-extraction.mjs'

const root = path.join(path.sep, 'repo')
const sampleFile = path.join(root, 'src', 'renderer', 'src', 'sample.ts')

describe('search keyword localization guards', () => {
  it('extracts searchKeywords tuples into both catalog references and extraction checks', () => {
    const source = [
      "import { searchKeywords as keywordsOf } from '../search/settings-search-keywords'",
      'const keywords = keywordsOf([',
      '  repo.displayName,',
      "  'plain-string',",
      "  ['settings.mcpServers.search.mcp', 'mcp'],",
      "  ['settings.mcpServers.search.tools', 'tools', { aliases: ['tool'] }]",
      '], t)'
    ].join('\n')

    const refs = collectLocalizationKeyReferences(sampleFile, source, root)
    expect(refs.map(({ key, fallback }) => ({ key, fallback }))).toEqual([
      { key: 'settings.mcpServers.search.mcp', fallback: 'mcp' },
      { key: 'settings.mcpServers.search.tools', fallback: 'tools' }
    ])

    const keywords = collectSearchKeywordReferences(sampleFile, source, root)
    expect(keywords.map(({ key, fallback }) => ({ key, fallback }))).toEqual([
      { key: 'settings.mcpServers.search.mcp', fallback: 'mcp' },
      { key: 'settings.mcpServers.search.tools', fallback: 'tools' }
    ])
  })

  it('flags missing and drifted searchKeywords tuples during extraction comparison', () => {
    const extracted = {
      settings: {
        shared: 'Shared'
      }
    }
    const english = {
      settings: {
        shared: 'Shared',
        mcpServers: {
          search: {
            tools: 'tools'
          }
        }
      }
    }
    const searchKeywords = [
      { key: 'settings.mcpServers.search.missing', fallback: 'missing' },
      { key: 'settings.mcpServers.search.tools', fallback: 'Tools' },
      { key: 'settings.shared', fallback: 'shared drifted' }
    ]

    const result = compareExtraction(extracted, english, searchKeywords)
    expect(result.missingFromEnglish).toEqual(['settings.mcpServers.search.missing'])
    expect(result.fallbackDrift).toEqual(['settings.shared', 'settings.mcpServers.search.tools'])
  })
})
