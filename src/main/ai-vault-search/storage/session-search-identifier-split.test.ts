import { describe, expect, it } from 'vitest'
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

  it('does not split plural acronyms, version tags, or plain capitalized words', () => {
    expect(identifierShadowTerms('APIs URLs PRs IDs LLMs MCPs SDKs IPv4')).toEqual([])
    expect(identifierShadowTerms('Hello World Parser Server')).toEqual([])
  })

  it('keeps plural acronyms intact next to punctuation and path separators', () => {
    expect(identifierShadowTerms('APIs.')).toEqual(['apis'])
    expect(identifierShadowTerms('docs/URLs.md')).toEqual(['docs', 'urls', 'md'])
    expect(identifierShadowTerms('SDKs-MCPServer')).toEqual(['sdks', 'mcpserver', 'mcp', 'server'])
    expect(identifierShadowTerms('LLMs. nextFile', 2)).toEqual(['llms', 'nextfile'])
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
