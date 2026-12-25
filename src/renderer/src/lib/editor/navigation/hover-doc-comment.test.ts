import { describe, expect, it } from 'vitest'
import { extractPrecedingDocComment as readComment } from './hover-doc-comment'
import { extractDeclarationSnippet } from './symbol-hover-resolver'

function extractPrecedingDocComment(lines: string[], index: number, hashComments: boolean) {
  const prefix = lines
    .slice(0, index)
    .map((line) => `${line}\n`)
    .join('')
  return readComment(prefix, prefix.length, hashComments)
}

describe('extractPrecedingDocComment', () => {
  it('treats // and # line comments ending in */ as line comments instead of block closers', () => {
    expect(
      extractPrecedingDocComment(['// Strips /* ... */', 'function strip() {}'], 1, false)
    ).toBe('Strips /* ... */')

    expect(
      extractPrecedingDocComment(
        ['/* File header */', 'const unrelated = 1', '// Strips /* ... */', 'function strip() {}'],
        3,
        false
      )
    ).toBe('Strips /* ... */')

    expect(
      extractPrecedingDocComment(
        [
          '/* File header */',
          'const unrelated = 1',
          '// Matches paths ending in */',
          'function match() {}'
        ],
        3,
        false
      )
    ).toBe('Matches paths ending in */')

    expect(extractPrecedingDocComment(['# Strips /* ... */', 'def strip():'], 1, true)).toBe(
      'Strips /* ... */'
    )

    expect(
      extractPrecedingDocComment(
        ['// Strips /* ... */', '// from source text.', 'function strip() {}'],
        2,
        false
      )
    ).toBe('Strips /* ... */\nfrom source text.')
  })

  it('preserves Markdown headings, inline comments, and private field names inside JSDoc blocks', () => {
    const lines = [
      '/**',
      ' * ## Example',
      ' * // returns 42',
      ' * #privateField',
      ' * **Important:** keep bold',
      ' */',
      'export function demo() {}'
    ]
    expect(extractPrecedingDocComment(lines, 6, false)).toBe(
      '## Example\n// returns 42\n#privateField\n**Important:** keep bold'
    )
  })

  it('keeps block comments closed by a // or # line intact without stripping the inner prefix', () => {
    expect(
      extractPrecedingDocComment(
        ['/*', '  See:', '  // foo() */', 'export function f() {}'],
        3,
        false
      )
    ).toBe('See:\n// foo()')

    expect(
      extractPrecedingDocComment(
        ['/*', '  See:', '  // glob src/* here */', 'function demo() {}'],
        3,
        false
      )
    ).toBe('See:\n// glob src/* here')

    expect(
      extractPrecedingDocComment(['/*', '  See:', '  # foo */', 'function f() {}'], 3, true)
    ).toBe('See:\n# foo')
  })

  it('preserves leading asterisks in single-line and plain block comments while stripping JSDoc gutters', () => {
    expect(
      extractPrecedingDocComment(
        ['/** **Important:** Adds two numbers. */', 'export function add() {}'],
        1,
        false
      )
    ).toBe('**Important:** Adds two numbers.')

    expect(
      extractPrecedingDocComment(
        ['/** *Note:* handles zero. */', 'export function add() {}'],
        1,
        false
      )
    ).toBe('*Note:* handles zero.')

    expect(
      extractPrecedingDocComment(
        ['/*', '  **Important:** keep bold', '*/', 'export function add() {}'],
        3,
        false
      )
    ).toBe('**Important:** keep bold')

    expect(
      extractPrecedingDocComment(
        ['/**', ' * Adds.', ' ***Note:** x', ' **see* y', ' */', 'export function f() {}'],
        5,
        false
      )
    ).toBe('Adds.\n**Note:** x\n*see* y')

    expect(
      extractPrecedingDocComment(
        ['/*', '** Open the db.', '** Returns 0.', '*/', 'int open() {}'],
        4,
        false
      )
    ).toBe('* Open the db.\n* Returns 0.')

    expect(extractPrecedingDocComment(['/**/', 'export function add() {}'], 1, false)).toBeNull()
  })

  it('never shows code or a fragment when the closing line does not end a short block above', () => {
    const trailing = [
      '/* File header */',
      'const a = 1',
      'const b = 2 /* note */',
      'function f() {}'
    ]
    expect(extractPrecedingDocComment(trailing, 3, false)).toBeNull()

    const long = ['/*', ...Array.from({ length: 30 }, () => '  text'), '  // example */', 'f() {}']
    expect(extractDeclarationSnippet(long.join('\n'), 33)).toEqual({
      signature: 'f() {}',
      docComment: null
    })

    const nested = ['/*', ' * Adds.', ' * Skips /* nested */ text.', ' */', 'fn add() {}']
    expect(extractPrecedingDocComment(nested, 4, false)).toBe('Adds.\nSkips /* nested */ text.')
  })
})
