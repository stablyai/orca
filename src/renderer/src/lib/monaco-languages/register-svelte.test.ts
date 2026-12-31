// @vitest-environment happy-dom
import * as monaco from 'monaco-editor'
import { beforeAll, expect, it } from 'vitest'
import { registerSvelteLanguage } from './register-svelte'

beforeAll(async () => {
  registerSvelteLanguage(monaco)
  // Embedded grammars load lazily; colorize waits for each one.
  for (const language of ['html', 'typescript', 'svelte']) {
    await monaco.editor.colorize('', language, {})
  }
})

function tokenize(source: string): string[][] {
  const lines = source.split('\n')
  return monaco.editor.tokenize(source, 'svelte').map((tokens, line) =>
    tokens
      .map(({ offset, type, language }, index) => ({
        text: lines[line].slice(offset, tokens[index + 1]?.offset).trim(),
        kind: `${language}:${type.split('.')[0]}`
      }))
      .filter(({ text }) => text)
      .map(({ text, kind }) => `${text} ${kind}`)
  )
}

it('keeps TypeScript through nested braces and a brace that ends its line', () => {
  const lines = tokenize(`<b
  onclick={(e) => {
    if (e) {
      return
    }
    // } {
    const f = 'F6'
  }}
>{#each xs as {a}}<i>{a}</i>{/each}`)

  expect(lines[2]).toContain('if typescript:keyword')
  expect(lines[3]).toEqual(['return typescript:keyword'])
  expect(lines[5]).toEqual(['// } { typescript:comment'])
  expect(lines[6]).toContain('const typescript:keyword')
  expect(lines[7]).toEqual(['}} svelte:delimiter'])
  expect(lines[8].slice(1, 11)).toEqual([
    '{#each svelte:keyword',
    'xs typescript:identifier',
    'as typescript:keyword',
    '{ svelte:delimiter',
    'a typescript:identifier',
    '} svelte:delimiter',
    '} svelte:keyword',
    '< html:delimiter',
    'i html:tag',
    '> html:delimiter'
  ])
})

it.each([
  ['strings', '{f("}")}'],
  ['nested templates', "{`https://x.dev/{${a ? `it's ${b}` : c}`}"],
  ['block comments', '{f(/* } */ a)}'],
  ['regex literals', '{f(/^https?:\\/\\/["}]/)}'],
  ['regex literals after an operator', '{a + /[`}]/.test(b)}'],
  ['strings continued on the next line', '{f("a\\\n`}")}'],
  ['lines past the embed budget', `{f({ a: "}${'x'.repeat(600)}" })}`]
])('returns to markup only at the outer brace past %s', (_name, expression) => {
  const lines = tokenize(`<p>${expression}</p>`)
  expect(lines.at(-1)?.slice(-4)).toEqual([
    '} svelte:delimiter',
    '</ html:delimiter',
    'p html:tag',
    '> html:delimiter'
  ])
})

it('returns to markup when a closing brace is missing', () => {
  expect(tokenize('<p>{f({ a: 1 )</p>\n<i>')[1]).toEqual([
    '< html:delimiter',
    'i html:tag',
    '> html:delimiter'
  ])
})
