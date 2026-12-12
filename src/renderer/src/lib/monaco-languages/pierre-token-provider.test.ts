import { readFileSync } from 'node:fs'
import type * as Monaco from 'monaco-editor'
import { createRequire } from 'node:module'
import { beforeAll, describe, expect, it } from 'vitest'
import { init, LiveTokenizer, tokenNames } from '@pierre/highlights/core'
import darkPlus from '@pierre/highlights/themes/dark-plus'
import lightPlus from '@pierre/highlights/themes/light-plus'
import {
  buildMarkdownRulesFromPierreTheme,
  withBuiltInMarkdownRules
} from './markdown-monaco-theme-rules'
import { mapMarkdownTokenName } from './markdown-pierre-tokens'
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
    const provider = createPierreTokensProviderFromRuntime(
      runtime,
      'markdown',
      mapMarkdownTokenName
    )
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

describe('Pierre line splices', () => {
  // Mirrors Monaco's state store: one splice batch per content event, then retokenize until states converge.
  it('keeps lines aligned and tokens fresh across batched multi-cursor edits', () => {
    let seed = 7
    const rnd = (n: number): number => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * n)
    }
    const vocab = ['int a = 1', '/* open', 'close */', '// c', 'foo(bar)', '']
    const inserts = ['\n', 'x', '/*', '*/', '\nint q = 9\n', '', 'a\n\nb']
    for (let run = 0; run < 150; run++) {
      const provider = createPierreTokensProviderFromRuntime(
        runtime,
        'groovy',
        defaultPierreScopeMapper('groovy')
      )
      const initial = provider.getInitialState() as Monaco.languages.IState & {
        session: { lines: { text: string; index: number }[] }
        orcaSpliceLines(changes: Monaco.editor.IModelContentChange[]): void
      }
      let doc = Array.from({ length: 5 + rnd(30) }, () => vocab[rnd(vocab.length)])
      let states: (Monaco.languages.IState | null)[] = doc.map(() => null)
      let tokens: Monaco.languages.IToken[][] = doc.map(() => [])
      let invalid = doc.map(() => true)
      const retokenize = (limit = Infinity): void => {
        for (
          let i = invalid.indexOf(true), n = 0;
          i !== -1 && n < limit;
          i = invalid.indexOf(true), n++
        ) {
          const result = provider.tokenize(doc[i], i === 0 ? initial : states[i - 1]!)
          tokens[i] = result.tokens
          invalid[i] = false
          if (!states[i]?.equals(result.endState)) {
            states[i] = result.endState
            invalid[i + 1] = i + 1 < doc.length
          }
        }
      }
      retokenize(rnd(2) ? Infinity : rnd(doc.length))
      for (let round = 1 + rnd(4); round > 0; round--) {
        const text = doc.join('\n')
        const offsets = Array.from({ length: 2 + 2 * rnd(10) }, () => rnd(text.length + 1)).sort(
          (a, b) => a - b
        )
        const toPosition = (offset: number): [number, number] => {
          let line = 0
          while (offset > doc[line].length) {
            offset -= doc[line++].length + 1
          }
          return [line + 1, offset + 1]
        }
        const tokenized = initial.session.lines.length
        let nextText = text
        let spliced = false
        let truncated = false
        const changes: Monaco.editor.IModelContentChange[] = []
        for (let j = offsets.length - 2; j >= 0; j -= 2) {
          const [startLineNumber, startColumn] = toPosition(offsets[j])
          const [endLineNumber, endColumn] = toPosition(offsets[j + 1])
          const insert = inserts[rnd(inserts.length)]
          const eol = insert.split('\n').length - 1
          nextText = nextText.slice(0, offsets[j]) + insert + nextText.slice(offsets[j + 1])
          const range = { startLineNumber, startColumn, endLineNumber, endColumn }
          changes.push({
            range,
            text: insert,
            rangeOffset: offsets[j],
            rangeLength: offsets[j + 1] - offsets[j]
          })
          spliced ||= startLineNumber + eol !== endLineNumber
          truncated ||= endLineNumber > tokenized && startLineNumber <= tokenized
          const removed = endLineNumber - startLineNumber + 1
          states.splice(startLineNumber - 1, removed - 1, ...Array<null>(eol).fill(null))
          tokens.splice(startLineNumber - 1, removed, ...Array.from({ length: eol + 1 }, () => []))
          invalid.splice(startLineNumber - 1, removed, ...Array<boolean>(eol + 1).fill(true))
        }
        const previousLength = doc.length
        doc = nextText.split('\n')
        if (spliced) {
          initial.orcaSpliceLines(changes)
          const lines = initial.session.lines
          if (!truncated && tokenized === previousLength) {
            expect(lines.length).toBe(doc.length)
          }
          lines.forEach((line, i) => {
            expect(line.index).toBe(i)
            if (i < lines.length - 1 || !truncated) {
              expect(line.text).toBe(doc[i])
            }
          })
        }
        retokenize()
      }
      const fresh = createPierreTokensProviderFromRuntime(
        runtime,
        'groovy',
        defaultPierreScopeMapper('groovy')
      )
      expect(tokens).toEqual(tokenizeLines(fresh, doc).map((result) => result.tokens))
    }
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
