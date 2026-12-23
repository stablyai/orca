import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { collectLocalizationKeyReferences } from '../catalog-validation/verify-localization-catalog.mjs'
import { collectSearchKeywordDiagnostics } from '../catalog-validation/verify-localization-catalog-search-keywords.mjs'
import { compareExtraction } from './verify-localization-extraction.mjs'

const root = path.join(path.sep, 'repo')
const sampleFile = path.join(root, 'src', 'renderer', 'src', 'sample.ts')

describe('search keyword localization guards', () => {
  it('accepts translateSearchKeyword bindings and rejects aliased or unbound translator calls', () => {
    const valid = [
      'const translateSearchKeyword = searchKeywordTranslator(t)',
      'const translateSearchKeyword = searchKeywordTranslator(t) as SearchKeywordTranslator',
      'const translateSearchKeyword = searchKeywordTranslator(t) satisfies SearchKeywordTranslator',
      'let translateSearchKeyword: SearchKeywordTranslator',
      'translateSearchKeyword = (searchKeywordTranslator(t) as SearchKeywordTranslator)'
    ].join('\n')
    expect(collectSearchKeywordDiagnostics(sampleFile, valid, root).translatorAliases).toEqual([])

    const invalid = [
      "import { searchKeywordTranslator as makeKeyword } from '../search/settings-search-keywords'",
      'const keyword = searchKeywordTranslator(t)',
      'const typedKeyword = searchKeywordTranslator(t) as SearchKeywordTranslator',
      'const satisfiedKeyword = searchKeywordTranslator(t) satisfies SearchKeywordTranslator',
      'let kw',
      'kw = makeKeyword(t)',
      "searchKeywordTranslator(t)('settings.sample.key', 'sample')"
    ].join('\n')
    expect(
      collectSearchKeywordDiagnostics(sampleFile, invalid, root).translatorAliases.map(
        ({ line, actualName }) => ({ line, actualName })
      )
    ).toEqual([
      { line: 2, actualName: 'keyword' },
      { line: 3, actualName: 'typedKeyword' },
      { line: 4, actualName: 'satisfiedKeyword' },
      { line: 6, actualName: 'kw' },
      { line: 7, actualName: '<unbound>' }
    ])
  })

  it('extracts searchKeywords object specs into both catalog references and extraction checks', () => {
    const source = [
      'const keywords = searchKeywords([',
      '  repo.displayName,',
      "  'plain-string',",
      "  { key: 'settings.mcpServers.search.mcp', fallback: 'mcp' },",
      "  { key: 'settings.mcpServers.search.tools', fallback: 'tools', aliases: ['tool'] }",
      '], t)'
    ].join('\n')

    const refs = collectLocalizationKeyReferences(sampleFile, source, root)
    expect(refs.map(({ key, fallback }) => ({ key, fallback }))).toEqual([
      { key: 'settings.mcpServers.search.mcp', fallback: 'mcp' },
      { key: 'settings.mcpServers.search.tools', fallback: 'tools' }
    ])

    const diagnostics = collectSearchKeywordDiagnostics(sampleFile, source, root)
    expect(diagnostics.keywordSpecs.map(({ key, fallback }) => ({ key, fallback }))).toEqual([
      { key: 'settings.mcpServers.search.mcp', fallback: 'mcp' },
      { key: 'settings.mcpServers.search.tools', fallback: 'tools' }
    ])
  })

  it('flags missing and drifted searchKeywords specs during extraction comparison', () => {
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
    const keywordSpecs = [
      { key: 'settings.mcpServers.search.missing', fallback: 'missing' },
      { key: 'settings.mcpServers.search.tools', fallback: 'Tools' },
      { key: 'settings.shared', fallback: 'shared drifted' }
    ]

    const result = compareExtraction(extracted, english, keywordSpecs)
    expect(result.missingFromEnglish).toEqual(['settings.mcpServers.search.missing'])
    expect(result.fallbackDrift).toEqual(['settings.shared', 'settings.mcpServers.search.tools'])
  })
})
