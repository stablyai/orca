import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { beforeAll, describe, expect, it } from 'vitest'
import { init, LiveTokenizer, tokenNames } from '@pierre/highlights/core'
import darkPlus from '@pierre/highlights/themes/dark-plus'
import lightPlus from '@pierre/highlights/themes/light-plus'
import {
  buildMarkdownRulesFromPierreTheme,
  withBuiltInMarkdownRules
} from './markdown-monaco-theme-rules'
import { createMarkdownTokensProviderFromRuntime } from './markdown-pierre-tokens'
import {
  createPierreTokensProviderFromRuntime,
  defaultPierreScopeMapper
} from './pierre-token-provider'

const require = createRequire(import.meta.url)

beforeAll(() => {
  const wasmPath = require.resolve('@pierre/highlights/highlights.wasm')
  init(new WebAssembly.Module(readFileSync(wasmPath)))
})

const runtime = { LiveTokenizer, tokenNames }

function tokenizeLines(
  provider: ReturnType<typeof createPierreTokensProviderFromRuntime>,
  lines: readonly string[]
) {
  let state = provider.getInitialState()
  return lines.map((line) => {
    const result = provider.tokenize(line, state)
    state = result.endState
    return result
  })
}

describe('createPierreTokensProviderFromRuntime', () => {
  it('tokenizes markdown frontmatter, inline formatting, and fenced code blocks with md.* scopes', () => {
    const provider = createMarkdownTokensProviderFromRuntime(runtime)
    const lines = [
      '---',
      'title: Hello',
      'count: 42',
      '---',
      '# Heading 1',
      '**bold** *italic* ***both*** ~~strike~~ `code` [link](https://example.com)',
      '- item',
      '```ts',
      'const x: number = 1 // note',
      '```'
    ]
    const results = tokenizeLines(provider, lines)

    expect(results[1].tokens.map((t) => t.scopes)).toContain('md.support.type.property-name')
    expect(results[2].tokens.map((t) => t.scopes)).toContain('md.constant.numeric')
    expect(results[4].tokens).toEqual([{ startIndex: 0, scopes: 'md.markup.heading' }])

    const inlineScopes = results[5].tokens.map((t) => t.scopes)
    expect(inlineScopes).toContain('md.markup.bold')
    expect(inlineScopes).toContain('md.markup.italic')
    expect(inlineScopes).toContain('md.markup.bold.italic')
    expect(inlineScopes).toContain('md.markup.strikethrough')
    expect(inlineScopes).toContain('md.markup.inline.raw')
    expect(inlineScopes).toContain('md.string.other.link.title.markdown')
    expect(inlineScopes).toContain('md.markup.underline.link')

    expect(results[6].tokens[0]?.scopes).toBe('md.punctuation.definition.list.begin.markdown')

    const fenceScopes = results[8].tokens.map((t) => t.scopes)
    expect(fenceScopes).toContain('md.storage.type')
    expect(fenceScopes).toContain('md.entity.name.type')
    expect(fenceScopes).toContain('md.constant.numeric')
    expect(fenceScopes).toContain('md.comment')
  })

  it('styles full markdown blockquote text as md.markup.quote without affecting tables or code fences', () => {
    const provider = createMarkdownTokensProviderFromRuntime(runtime)
    const lines = [
      '> This is a quote',
      '>> Nested quote',
      '   > Indented quote',
      '- > Quoted list item',
      '> Quote with **bold** and `code` tail',
      '| a > b | c |',
      '```ts',
      'const x = a > b',
      '```',
      '> ```ts',
      '> const y = 1;',
      '> ```'
    ]
    const results = tokenizeLines(provider, lines)

    // Plain and nested blockquotes coalesce marker + text into md.markup.quote.
    expect(results[0].tokens).toEqual([{ startIndex: 0, scopes: 'md.markup.quote' }])
    expect(results[1].tokens).toEqual([{ startIndex: 0, scopes: 'md.markup.quote' }])
    // Leading indentation stays plain while marker + text get md.markup.quote.
    expect(results[2].tokens).toEqual([
      { startIndex: 0, scopes: 'md.text.html.markdown' },
      { startIndex: 3, scopes: 'md.markup.quote' }
    ])
    // List marker keeps its own scope while the nested quote text gets md.markup.quote.
    expect(results[3].tokens).toEqual([
      { startIndex: 0, scopes: 'md.punctuation.definition.list.begin.markdown' },
      { startIndex: 2, scopes: 'md.markup.quote' }
    ])
    // Inline formatting inside a blockquote keeps its own scopes while surrounding prose gets md.markup.quote.
    expect(results[4].tokens).toEqual([
      { startIndex: 0, scopes: 'md.markup.quote' },
      { startIndex: 13, scopes: 'md.markup.bold' },
      { startIndex: 21, scopes: 'md.markup.quote' },
      { startIndex: 26, scopes: 'md.markup.inline.raw' },
      { startIndex: 32, scopes: 'md.markup.quote' }
    ])
    // Table cell text must not be treated as a blockquote even though `|` uses `punctuation.markup` and a cell contains `>`.
    expect(results[5].tokens).toEqual([
      { startIndex: 0, scopes: 'md.markup.quote' },
      { startIndex: 1, scopes: 'md.text.html.markdown' },
      { startIndex: 8, scopes: 'md.markup.quote' },
      { startIndex: 9, scopes: 'md.text.html.markdown' },
      { startIndex: 12, scopes: 'md.markup.quote' }
    ])
    // Comparisons in code fences are operators, never blockquotes.
    expect(results[7].tokens.map((t) => t.scopes)).not.toContain('md.markup.quote')
    // Code fences inside a blockquote keep code tokens and code punctuation unstyled as prose.
    expect(results[10].tokens).toEqual([
      { startIndex: 0, scopes: 'md.markup.quote' },
      { startIndex: 2, scopes: 'md.storage.type' },
      { startIndex: 8, scopes: 'md.variable' },
      { startIndex: 10, scopes: 'md.keyword.operator' },
      { startIndex: 12, scopes: 'md.constant.numeric' },
      { startIndex: 13, scopes: 'md.text.html.markdown' }
    ])
  })

  it.each([
    ['cmake', ['cmake_minimum_required(VERSION 3.20)', '# comment'], 'type.cmake', 'comment.cmake'],
    ['groovy', ['@Override', 'def x = 42 // hi'], 'annotation.groovy', 'comment.groovy'],
    ['lean', ['theorem add_zero (n : Nat) := by', '-- proof'], 'keyword.lean', 'comment.lean'],
    ['nim', ['proc greet(name: string) =', '# comment'], 'keyword.nim', 'comment.nim'],
    ['typst', ['= Heading', '*bold* // comment'], 'keyword.heading.typst', 'comment.typst'],
    ['zig', ['pub fn main() void {', '  const n: u32 = 42; // hi'], 'keyword.zig', 'comment.zig']
  ] as const)(
    'tokenizes %s into standard Monaco scopes',
    (lang, lines, firstScope, secondScope) => {
      const provider = createPierreTokensProviderFromRuntime(
        runtime,
        lang,
        defaultPierreScopeMapper(lang)
      )
      const results = tokenizeLines(provider, lines)
      expect(results[0].tokens.map((t) => t.scopes)).toContain(firstScope)
      expect(results[1].tokens.map((t) => t.scopes)).toContain(secondScope)
    }
  )

  it('tracks incremental state convergence across single-line and multiline edits', () => {
    const provider = createPierreTokensProviderFromRuntime(
      runtime,
      'groovy',
      defaultPierreScopeMapper('groovy')
    )
    const initial = ['int a = 1', 'int b = 2', 'int c = 3 */', 'int d = 4']
    const pass1 = tokenizeLines(provider, initial)

    // Same-state edit on line 1: outgoing state matches, so Monaco stops after line 1.
    const sameStateEdit = provider.tokenize('int b = 99', pass1[0].endState)
    expect(sameStateEdit.endState.equals(pass1[1].endState)).toBe(true)

    // Opening a block comment on line 1 invalidates line 1's outgoing state and colors line 2 as a comment.
    const openComment = provider.tokenize('/* int b = 99', pass1[0].endState)
    expect(openComment.endState.equals(pass1[1].endState)).toBe(false)

    const line2AfterOpen = provider.tokenize('int c = 3 */', openComment.endState)
    expect(line2AfterOpen.tokens).toEqual([{ startIndex: 0, scopes: 'comment.groovy' }])

    // Closing the block comment on line 1 invalidates again and restores line 2's code tokens.
    const closeComment = provider.tokenize('/* int b */', pass1[0].endState)
    expect(closeComment.endState.equals(openComment.endState)).toBe(false)

    const line2AfterClose = provider.tokenize('int c = 3', closeComment.endState)
    expect(line2AfterClose.tokens.map((t) => t.scopes)).toContain('type.groovy')
    expect(line2AfterClose.tokens.map((t) => t.scopes)).toContain('number.groovy')
  })

  it('isolates concurrent models sharing one TokensProvider and survives lone CR / oversized lines', () => {
    const provider = createPierreTokensProviderFromRuntime(
      runtime,
      'groovy',
      defaultPierreScopeMapper('groovy')
    )
    const modelAState0 = provider.tokenize('/* open comment', provider.getInitialState()).endState
    const modelBState0 = provider.tokenize('int x = 1', provider.getInitialState()).endState

    const modelALine1 = provider.tokenize('still comment', modelAState0)
    const modelBLine1 = provider.tokenize('int y = 2', modelBState0)
    expect(modelALine1.tokens).toEqual([{ startIndex: 0, scopes: 'comment.groovy' }])
    expect(modelBLine1.tokens.map((t) => t.scopes)).toContain('type.groovy')

    // Lone CR and oversized lines must not shift line indices for subsequent lines.
    const crLine = provider.tokenize('int z = 3\r// ok', modelBLine1.endState)
    expect(crLine.tokens.map((t) => t.scopes)).toContain('comment.groovy')
    const hugeLine = provider.tokenize('a'.repeat(20_005), crLine.endState)
    expect(hugeLine.tokens).toEqual([{ startIndex: 0, scopes: 'source.groovy' }])
    const afterHuge = provider.tokenize('// after huge', hugeLine.endState)
    expect(afterHuge.tokens).toEqual([{ startIndex: 0, scopes: 'comment.groovy' }])
  })
})

describe('buildMarkdownRulesFromPierreTheme', () => {
  it('builds Dark+ and Light+ md.* rules and respects plugin overrides', () => {
    const dark = buildMarkdownRulesFromPierreTheme(darkPlus)
    const light = buildMarkdownRulesFromPierreTheme(lightPlus)

    expect(dark.plainForeground).toBe('#d4d4d4')
    expect(light.plainForeground).toBe('#000000')

    const darkHeading = dark.rules.find((r) => r.token === 'md.markup.heading')
    expect(darkHeading).toEqual({
      token: 'md.markup.heading',
      foreground: '#569cd6',
      fontStyle: 'bold'
    })
    const darkBoldItalic = dark.rules.find((r) => r.token === 'md.markup.bold.italic')
    expect(darkBoldItalic?.fontStyle).toBe('bold italic')
    const darkStrike = dark.rules.find((r) => r.token === 'md.markup.strikethrough')
    expect(darkStrike?.fontStyle).toBe('strikethrough')

    const merged = withBuiltInMarkdownRules(
      {
        base: 'vs-dark',
        inherit: true,
        colors: { 'editor.background': '#1e1e1e', 'editor.foreground': '#d4d4d4' },
        rules: [{ token: 'md.markup.heading', foreground: '#ff00ff' }]
      },
      dark
    )
    const headingRules = merged.rules.filter((r) => r.token === 'md.markup.heading')
    // Plugin override wins on foreground while built-in supplies missing bold fontStyle.
    expect(headingRules).toEqual([
      { token: 'md.markup.heading', fontStyle: 'bold' },
      { token: 'md.markup.heading', foreground: '#ff00ff' }
    ])
  })
})
