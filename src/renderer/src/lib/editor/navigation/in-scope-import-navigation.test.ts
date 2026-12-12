import { describe, expect, it } from 'vitest'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'

const FILES: Record<string, string> = {
  '/repo/src/old.ts': 'export function pay() {}\n',
  '/repo/src/live.ts': 'export function pay() {}\n',
  '/repo/app/old.py': 'def charge(amount):\n    return amount\n',
  '/repo/app/live.py': 'def charge(amount):\n    return amount\n'
}

const host: DefinitionSearchHost = {
  searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
  pathsExist: async (paths) => paths.map((p) => p in FILES),
  readFile: async (p) => (p in FILES ? { content: FILES[p] } : null)
}

/** Resolves F12 on the last `symbol` of 1-based `line` and returns `relativePath:line` targets. */
async function resolveAt(
  relativePath: string,
  lines: string[],
  line: number,
  symbol: string
): Promise<string[]> {
  clearDefinitionResolutionCache()
  const lineText = lines[line - 1]
  const results = await resolveSymbolDefinitions(
    {
      worktreePath: '/repo',
      filePath: `/repo/${relativePath}`,
      relativePath,
      languageId: relativePath.endsWith('.py') ? 'python' : 'typescript',
      sourceText: lines.join('\n'),
      lineText,
      lineNumber: line,
      column: lineText.lastIndexOf(symbol) + 2,
      symbolName: symbol
    },
    host
  )
  return results.map((r) => `${r.relativePath}:${r.line}`)
}

describe('TS/JS import bindings come from the syntax tree', () => {
  const commentedImport = [
    '/*',
    "import { pay } from './old'",
    '*/',
    "import { pay } from './live'",
    'function outer() {',
    '  const pay = 1',
    '  return pay',
    '}',
    'pay(12)'
  ]

  it('skips an import inside a block comment', async () => {
    expect(await resolveAt('src/main.ts', commentedImport, 9, 'pay')).toEqual(['src/live.ts:1'])
  })

  it('lets a function-local binding win inside its own function', async () => {
    expect(await resolveAt('src/main.ts', commentedImport, 7, 'pay')).toEqual(['src/main.ts:6'])
  })

  it('skips an import inside a template literal', async () => {
    const lines = [
      'const fixture = `',
      "import { pay as bill } from './old'",
      '`',
      "import { pay as bill } from './live'",
      'bill(12)'
    ]
    expect(await resolveAt('src/main.ts', lines, 5, 'bill')).toEqual(['src/live.ts:1'])
  })

  it('still resolves an import below a syntax error while editing', async () => {
    const lines = ['const pending = (', "import { pay as bill } from './live'", 'bill(12)']
    expect(await resolveAt('src/main.ts', lines, 3, 'bill')).toEqual(['src/live.ts:1'])
  })

  it('keeps a same-file method ahead of a same-named import for member access', async () => {
    const lines = [
      "import { pay } from './live'",
      'function make() {',
      '  return { pay() {} }',
      '}',
      'make().pay()'
    ]
    expect(await resolveAt('src/main.ts', lines, 5, 'pay')).toEqual(['src/main.ts:3'])
  })
})

describe('Python import bindings come from the syntax tree', () => {
  const aliasImport = ['from .live import charge as bill', 'bill(12)']

  it('resolves a relative aliased import', async () => {
    expect(await resolveAt('app/main.py', aliasImport, 2, 'bill')).toEqual(['app/live.py:1'])
  })

  it('skips an import inside a docstring', async () => {
    const lines = ['"""', '    from .old import charge as bill', '"""', ...aliasImport]
    expect(await resolveAt('app/main.py', lines, 5, 'bill')).toEqual(['app/live.py:1'])
  })

  it('sees an import between strings that contain triple quotes', async () => {
    const lines = ['Q = \'"""\'', aliasImport[0], 'R = \'"""\'', aliasImport[1]]
    expect(await resolveAt('app/main.py', lines, 4, 'bill')).toEqual(['app/live.py:1'])
  })

  it('skips docstring imports while a syntax error hides the tree', async () => {
    const lines = [
      '"""',
      '    from .old import charge',
      '    from app.old import charge',
      '"""',
      'from app.live import charge',
      'def broken(:',
      'charge(12)'
    ]
    expect(await resolveAt('app/main.py', lines, 7, 'charge')).toEqual(['app/live.py:1'])
  })

  const nestedDefinition = [
    'from app.live import charge',
    'def outer():',
    '    def charge(local):',
    '        return local',
    '    return charge(1)',
    'charge(12)'
  ]

  it('follows the import at module level over a def nested in another function', async () => {
    expect(await resolveAt('app/main.py', nestedDefinition, 6, 'charge')).toEqual(['app/live.py:1'])
  })

  it('lets the nested def win inside its enclosing function', async () => {
    expect(await resolveAt('app/main.py', nestedDefinition, 5, 'charge')).toEqual(['app/main.py:3'])
  })
})
