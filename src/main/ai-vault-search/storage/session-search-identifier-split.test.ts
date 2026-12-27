import { describe, expect, it } from 'vitest'
import { planSessionSearchQuery } from '../query/session-search-query-planner'
import { identifierShadowTerms, identifierShadowText } from './session-search-identifier-split'

describe('identifierShadowTerms', () => {
  it('splits acronym-prefixed PascalCase identifiers into shadow terms', () => {
    expect(identifierShadowTerms('HTMLParser')).toEqual(['htmlparser', 'html', 'parser'])
    expect(identifierShadowTerms('MCPServer')).toEqual(['mcpserver', 'mcp', 'server'])
    expect(identifierShadowTerms('HTTPClient')).toEqual(['httpclient', 'http', 'client'])
    expect(identifierShadowTerms('APIKey')).toEqual(['apikey', 'api', 'key'])
    expect(identifierShadowTerms('XMLHttp')).toEqual(['xmlhttp', 'xml', 'http'])
    expect(identifierShadowText('Fix MCPServer in HTMLParser')).toBe(
      'mcpserver mcp server htmlparser html parser'
    )
  })

  it('expands acronym-prefixed PascalCase terms in query planning', () => {
    expect(planSessionSearchQuery('MCPServer').terms).toEqual([
      'MCPServer',
      'mcpserver',
      'mcp',
      'server'
    ])
    expect(planSessionSearchQuery('HTMLParser').terms).toEqual([
      'HTMLParser',
      'htmlparser',
      'html',
      'parser'
    ])
  })

  it('does not split plural acronyms, version tags, or plain capitalized words', () => {
    expect(identifierShadowTerms('APIs URLs PRs IDs LLMs MCPs SDKs IPv4')).toEqual([])
    expect(identifierShadowTerms('Hello World Parser Server')).toEqual([])
  })

  it('keeps existing camelCase, all-caps, and separator splitting behavior', () => {
    expect(identifierShadowTerms('XMLHttpRequest')).toEqual([
      'xmlhttprequest',
      'xml',
      'http',
      'request'
    ])
    expect(identifierShadowTerms('camelCase snake_case a/b.ts HTTP')).toEqual([
      'camelcase',
      'camel',
      'case',
      'snake',
      'ts',
      'http'
    ])
  })
})
