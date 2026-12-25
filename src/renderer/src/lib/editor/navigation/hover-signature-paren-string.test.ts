import { describe, expect, it } from 'vitest'
import type { LanguageFamilyId } from './language-grammar-registry'
import { extractDeclarationSnippet } from './symbol-hover-resolver'

const HEADERS: readonly [string, LanguageFamilyId, string][] = [
  ['an unmatched paren in a default string', 'ecmascript', 'function f(prefix = "(") {'],
  ['closing parens in a multiline default', 'ecmascript', 'function f(\n  suffix = ") "\n) {'],
  ['a quote in a regex default', 'ecmascript', 'function f(pattern = /"/) {'],
  ['a slash and paren in a regex class', 'ecmascript', 'function f(pattern = /[/(]/, b = "x") {'],
  ['division', 'ecmascript', 'function f(a = (1 / 2), b = (3 / 4)) {'],
  ['a continued string', 'ecmascript', 'function f(s = "hello\\\n(world") {'],
  ['a continued template', 'ecmascript', 'function f(s = `a\\\n(b`) {'],
  ['a paren in a comment', 'ecmascript', "function f(\n  a, // don't (\n  b /* ( */\n) {"],
  ['a lifetime', 'rust', "fn borrow(value: &'static str) -> &'static str {"],
  ['two lifetimes', 'rust', "fn pick<'a,'b>(x: &'a str, y: &'b str) -> &'a str {"],
  ['a character literal', 'cpp', "void split(char open = '(', int max = 1'000) {"],
  ['a raw string ending in a backslash', 'go', 'var root = join(`C:\\`, name)'],
  ['a verbatim string ending in a backslash', 'csharp', 'string P = Combine(@"C:\\", "x");'],
  ['floor division', 'python', 'def f(half=7 // 2):'],
  ['a hash comment', 'python', "def f(\n    a,  # don't (\n    b='('\n):"],
  ['a parameter attribute', 'php', "function f(#[SensitiveParameter] $key, $sep = '(') {"]
]

describe('hover signature stops at the header', () => {
  it.each(HEADERS)('with %s', (_case, family, header) => {
    const source = `${header}\n  body()\n}`
    expect(extractDeclarationSnippet(source, 1, family)?.signature).toBe(header.replace(/ \{$/, ''))
  })
})
