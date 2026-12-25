import { beforeEach, describe, expect, it, vi } from 'vitest'
import { escapeRegex } from '../../../../../shared/text/regex-escaping'
import {
  buildRelativeImportCandidates,
  extractImportSpecifierAtColumn,
  findLocalSymbolImport,
  joinWorktreePath
} from './import-path-resolver'
import { GRAMMAR_SPECS, type TreeSitterGrammarId } from './language-grammar-registry'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'
import { findDefinitionsInText } from './tree-sitter-runtime'
import { searchWorkspaceSymbols } from './workspace-symbol-resolver'

const LANGUAGE_FIXTURES: Record<
  TreeSitterGrammarId,
  { symbol: string; expectedLine: number; source: string }
> = {
  typescript: {
    symbol: 'composePrompt',
    expectedLine: 3,
    source: [
      '// composePrompt in comment',
      'const label = "composePrompt"',
      'export function composePrompt(name: string): string {',
      '  return name',
      '}',
      'composePrompt("call")'
    ].join('\n')
  },
  tsx: {
    symbol: 'UserBadge',
    expectedLine: 2,
    source: [
      '// UserBadge comment',
      'export const UserBadge = () => <span>UserBadge</span>',
      'const el = <UserBadge />'
    ].join('\n')
  },
  javascript: {
    symbol: 'formatDate',
    expectedLine: 2,
    source: [
      '// formatDate',
      'export function formatDate(d) { return String(d) }',
      'formatDate(1)'
    ].join('\n')
  },
  python: {
    symbol: 'build_index',
    expectedLine: 2,
    source: [
      '# build_index',
      'def build_index(items):',
      '    return list(items)',
      'build_index([])'
    ].join('\n')
  },
  go: {
    symbol: 'NewServer',
    expectedLine: 3,
    source: [
      'package main',
      '// NewServer',
      'func NewServer() int { return 1 }',
      'func main() { _ = NewServer() }'
    ].join('\n')
  },
  rust: {
    symbol: 'parse_frame',
    expectedLine: 2,
    source: ['// parse_frame', 'pub fn parse_frame(buf: &[u8]) -> usize { buf.len() }'].join('\n')
  },
  java: {
    symbol: 'LocalizedController',
    expectedLine: 2,
    source: [
      '// LocalizedController',
      'public class LocalizedController {',
      '  void run() {}',
      '}'
    ].join('\n')
  },
  cpp: {
    symbol: 'FLOAT32',
    expectedLine: 2,
    source: ['// FLOAT32', 'typedef float FLOAT32;', 'FLOAT32 x = 1.0f;'].join('\n')
  },
  csharp: {
    symbol: 'OrderService',
    expectedLine: 2,
    source: ['// OrderService', 'public class OrderService {', '  public void Run() {}', '}'].join(
      '\n'
    )
  },
  ruby: {
    symbol: 'calculate_tax',
    expectedLine: 2,
    source: ['# calculate_tax', 'def calculate_tax(amount)', '  amount * 0.1', 'end'].join('\n')
  },
  php: {
    symbol: 'InvoiceController',
    expectedLine: 3,
    source: ['<?php', '// InvoiceController', 'class InvoiceController {}'].join('\n')
  },
  bash: {
    symbol: 'deploy_release',
    expectedLine: 2,
    source: ['# deploy_release', 'deploy_release() {', '  echo ok', '}', 'deploy_release'].join(
      '\n'
    )
  }
}

describe('tree-sitter definition queries', () => {
  it('compiles and resolves definitions across every registered grammar while ignoring comments and calls', async () => {
    for (const spec of GRAMMAR_SPECS) {
      const fixture = LANGUAGE_FIXTURES[spec.id]
      const sites = await findDefinitionsInText(spec.id, fixture.source, fixture.symbol)
      expect(sites, `grammar ${spec.id}`).toHaveLength(1)
      expect(sites[0]?.line, `grammar ${spec.id}`).toBe(fixture.expectedLine)
    }
  })
})

describe('import-path-resolver', () => {
  it('blocks path traversal above worktree root and handles POSIX and Windows roots', () => {
    expect(buildRelativeImportCandidates('src/a.ts', '../../../etc/passwd', 'ecmascript')).toEqual(
      []
    )
    expect(buildRelativeImportCandidates('src/a.ts', './utils.js', 'ecmascript')).toContain(
      'src/utils.ts'
    )
    expect(joinWorktreePath('/repo/wt', 'src/utils.ts')).toBe('/repo/wt/src/utils.ts')
    expect(joinWorktreePath('C:\\Users\\dev\\repo', 'src/utils.ts')).toBe(
      'C:\\Users\\dev\\repo\\src\\utils.ts'
    )
    expect(joinWorktreePath('\\\\wsl.localhost\\Ubuntu\\repo', 'src/utils.ts')).toBe(
      '\\\\wsl.localhost\\Ubuntu\\repo\\src\\utils.ts'
    )
  })

  it('extracts relative specifiers at cursor and resolves aliased local imports', () => {
    const line = `import { composePrompt as buildPrompt } from './prompts/helpers'`
    const specifier = extractImportSpecifierAtColumn(
      line,
      line.indexOf('helpers') + 1,
      'ecmascript'
    )
    expect(specifier?.specifier).toBe('./prompts/helpers')

    expect(findLocalSymbolImport(line, 'buildPrompt', 'ecmascript')).toEqual({
      specifier: './prompts/helpers',
      importedName: 'composePrompt'
    })

    // Must not over-match across earlier `export const ...` statements into a later `from`.
    const multiStatement = [
      'export const unrelated = 1;',
      'const other = 2;',
      `import { realFn } from './real'`
    ].join('\n')
    expect(findLocalSymbolImport(multiStatement, 'unrelated', 'ecmascript')).toBeNull()
    expect(findLocalSymbolImport(multiStatement, 'realFn', 'ecmascript')).toEqual({
      specifier: './real',
      importedName: 'realFn'
    })

    // Multi-line parenthesized Python relative import with comment after earlier item + alias.
    const pyMultiLine = [
      'from ..core.helpers import (',
      '    first,  # comment before next line',
      '    build_index as make_idx,  # alias',
      ')'
    ].join('\n')
    expect(findLocalSymbolImport(pyMultiLine, 'make_idx', 'python')).toEqual({
      specifier: '..core.helpers',
      importedName: 'build_index'
    })

    // Suffix-specific TypeScript ESM swaps (.mjs -> .mts, .cjs -> .cts) and file-before-dir order.
    expect(buildRelativeImportCandidates('src/a.ts', './codec.mjs', 'ecmascript')).toEqual([
      'src/codec.mjs',
      'src/codec.mts',
      'src/codec.d.mts'
    ])
    expect(buildRelativeImportCandidates('src/a.ts', './codec.cjs', 'ecmascript')).toEqual([
      'src/codec.cjs',
      'src/codec.cts',
      'src/codec.d.cts'
    ])
    const widgetCandidates = buildRelativeImportCandidates('src/a.ts', './widgets', 'ecmascript')
    expect(widgetCandidates.indexOf('src/widgets/index.ts')).toBeLessThan(
      widgetCandidates.indexOf('src/widgets')
    )

    // Bounded linear scan: 5,000 repeated `import ` tokens must return null immediately.
    const longComment = `// ${'import '.repeat(5000)}`
    expect(extractImportSpecifierAtColumn(longComment, 100, 'ecmascript')).toBeNull()
  })

  it('prefers a Python package over a same-named module for relative imports', () => {
    // CPython imports `foo/__init__.py` when `foo/` and `foo.py` coexist, as the absolute resolver already does.
    const moduleCandidates = buildRelativeImportCandidates('app/main.py', '.foo', 'python')
    expect(moduleCandidates.indexOf('app/foo/__init__.py')).toBeLessThan(
      moduleCandidates.indexOf('app/foo.py')
    )
    const packageCandidates = buildRelativeImportCandidates('app/main.py', '.', 'python')
    expect(packageCandidates.indexOf('app/__init__.py')).toBeLessThan(
      packageCandidates.indexOf('app.py')
    )
  })

  it('ignores comments inside and around an ES import clause', () => {
    const commented = [
      'import {',
      '  pay, // legacy alias',
      '  /* billing */ refund',
      "} from './billing'"
    ].join('\n')
    expect(findLocalSymbolImport(commented, 'pay', 'ecmascript')).toEqual({
      specifier: './billing',
      importedName: 'pay'
    })
    expect(findLocalSymbolImport(commented, 'refund', 'ecmascript')).toEqual({
      specifier: './billing',
      importedName: 'refund'
    })
    expect(
      findLocalSymbolImport(`import pay /* primary */ from './pay'`, 'pay', 'ecmascript')
    ).toEqual({
      specifier: './pay',
      importedName: 'pay',
      isDefault: true
    })
  })
})

describe('destructured bindings, default imports, shadowing, and cache safety', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
  })

  it('captures destructured TypeScript bindings without capturing object keys', async () => {
    const source = [
      'const obj = { key: 1, value: 2 }',
      'const { value } = obj',
      'const { key: renamed } = obj',
      'const [firstItem] = [1]'
    ].join('\n')
    expect((await findDefinitionsInText('typescript', source, 'value')).map((s) => s.line)).toEqual(
      [2]
    )
    expect(
      (await findDefinitionsInText('typescript', source, 'renamed')).map((s) => s.line)
    ).toEqual([3])
    expect((await findDefinitionsInText('typescript', source, 'key')).map((s) => s.line)).toEqual(
      []
    )
    expect(
      (await findDefinitionsInText('typescript', source, 'firstItem')).map((s) => s.line)
    ).toEqual([4])
  })

  it('resolves default imports to export default and prefers shadowing local bindings', async () => {
    const host: DefinitionSearchHost = {
      searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
      pathsExist: async (paths) => paths.map((p) => p.endsWith('/src/worker.ts')),
      readFile: async () => ({ content: 'export default function start() {\n  return 1\n}\n' })
    }

    const defaultSource = `import run from './worker'\nrun()\n`
    const defaultTargets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/index.ts',
        relativePath: 'src/index.ts',
        languageId: 'typescript',
        sourceText: defaultSource,
        lineText: 'run()',
        lineNumber: 2,
        column: 2,
        symbolName: 'run'
      },
      host
    )
    expect(defaultTargets[0]?.relativePath).toBe('src/worker.ts')
    expect(defaultTargets[0]?.line).toBe(1)

    const shadowedSource = [
      `import { run } from './worker'`,
      'function main() {',
      '  const run = () => 1',
      '  run()',
      '}'
    ].join('\n')
    const shadowedTargets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/shadow.ts',
        relativePath: 'src/shadow.ts',
        languageId: 'typescript',
        sourceText: shadowedSource,
        lineText: '  run()',
        lineNumber: 4,
        column: 4,
        symbolName: 'run'
      },
      host
    )
    expect(shadowedTargets[0]?.relativePath).toBe('src/shadow.ts')
    expect(shadowedTargets[0]?.line).toBe(3)
  })

  it('isolates cache by modelInstanceId, passes ripgrep filters, and skips caching failed reads', async () => {
    let failReads = true
    const searchFiles = vi.fn(async () => ({
      files: [{ filePath: '/repo/src/target.ts', relativePath: 'src/target.ts', matches: [] }],
      totalMatches: 1,
      truncated: false
    }))
    const host: DefinitionSearchHost = {
      searchFiles,
      pathsExist: async (paths) => paths.map(() => false),
      readFile: async () => {
        if (failReads) {
          throw new Error('transient read error')
        }
        return { content: 'export function targetSym() {}\n' }
      }
    }

    const base = {
      worktreePath: '/repo',
      filePath: '/repo/src/caller.ts',
      relativePath: 'src/caller.ts',
      languageId: 'typescript',
      sourceText: 'targetSym()\n',
      lineText: 'targetSym()',
      lineNumber: 1,
      column: 2,
      symbolName: 'targetSym',
      contentVersion: 1
    }

    // Transient read failure returns empty without caching the miss.
    expect(await resolveSymbolDefinitions({ ...base, modelInstanceId: 1 }, host)).toEqual([])
    expect(searchFiles).toHaveBeenCalledWith(
      expect.objectContaining({
        includePattern: expect.stringContaining('*.ts'),
        excludePattern: '/src/caller.ts'
      }),
      undefined
    )

    // Retry immediately succeeds once read recovers.
    failReads = false
    const recovered = await resolveSymbolDefinitions({ ...base, modelInstanceId: 1 }, host)
    expect(recovered[0]?.relativePath).toBe('src/target.ts')

    // Distinct modelInstanceId (e.g. diff original vs modified pane) does not share cache slot.
    const original = await resolveSymbolDefinitions(
      {
        ...base,
        modelInstanceId: 2,
        sourceText: 'export function targetSym() {}\ntargetSym()\n',
        lineNumber: 2
      },
      host
    )
    expect(original[0]?.relativePath).toBe('src/caller.ts')
    expect(original[0]?.line).toBe(1)
  })
})

describe('concurrency, cancellation, and size bounds', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
  })

  it('handles concurrent multi-language parses without cross-language parser interference', async () => {
    const grammars: TreeSitterGrammarId[] = ['typescript', 'python', 'go', 'rust', 'java', 'cpp']
    const results = await Promise.all(
      grammars.map((id) =>
        findDefinitionsInText(id, LANGUAGE_FIXTURES[id].source, LANGUAGE_FIXTURES[id].symbol)
      )
    )
    for (let i = 0; i < grammars.length; i += 1) {
      const id = grammars[i]
      expect(results[i], `concurrent ${id}`).toHaveLength(1)
      expect(results[i]?.[0]?.line, `concurrent ${id}`).toBe(LANGUAGE_FIXTURES[id].expectedLine)
    }
  })

  it('skips binary/oversized files and does not cache cancelled lookups', async () => {
    const controller = new AbortController()
    controller.abort()
    const searchFiles = vi.fn(async () => ({
      files: [
        { filePath: '/repo/src/huge.ts', relativePath: 'src/huge.ts', matches: [] },
        { filePath: '/repo/src/bin.ts', relativePath: 'src/bin.ts', matches: [] },
        { filePath: '/repo/src/good.ts', relativePath: 'src/good.ts', matches: [] }
      ],
      totalMatches: 3,
      truncated: false
    }))
    const host: DefinitionSearchHost = {
      searchFiles,
      pathsExist: async (paths) => paths.map(() => false),
      readFile: async (filePath) => {
        if (filePath.endsWith('huge.ts')) {
          return { content: `export function targetFn() {}\n${'x'.repeat(600_000)}` }
        }
        if (filePath.endsWith('bin.ts')) {
          return { content: 'export function targetFn() {}', isBinary: true }
        }
        return { content: 'export function targetFn() { return 1 }\n' }
      }
    }

    const baseReq = {
      worktreePath: '/repo',
      filePath: '/repo/src/caller.ts',
      relativePath: 'src/caller.ts',
      languageId: 'typescript',
      sourceText: 'targetFn()\n',
      lineText: 'targetFn()',
      lineNumber: 1,
      column: 2,
      symbolName: 'targetFn'
    }

    // Aborted call returns empty without calling search or caching.
    expect(await resolveSymbolDefinitions({ ...baseReq, signal: controller.signal }, host)).toEqual(
      []
    )
    expect(searchFiles).not.toHaveBeenCalled()

    // Subsequent non-aborted call succeeds and skips huge + binary files.
    const hits = await resolveSymbolDefinitions(baseReq, host)
    expect(hits.map((h) => h.relativePath)).toEqual(['src/good.ts'])
  })
})

describe('resolveSymbolDefinitions', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
  })

  it('resolves aliased local imports directly without running workspace search', async () => {
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      pathsExist: async (paths) => paths.map((p) => p.endsWith('/src/prompts/helpers.ts')),
      readFile: async () => ({
        content: 'export function composePrompt() {\n  return "ok"\n}\n'
      })
    }

    const sourceText = `import { composePrompt as buildPrompt } from './prompts/helpers'\nbuildPrompt()\n`
    const results = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/index.ts',
        relativePath: 'src/index.ts',
        languageId: 'typescript',
        sourceText,
        lineText: 'buildPrompt()',
        lineNumber: 2,
        column: 3,
        symbolName: 'buildPrompt'
      },
      host
    )

    expect(searchFiles).not.toHaveBeenCalled()
    expect(results).toEqual([
      {
        filePath: '/repo/src/prompts/helpers.ts',
        relativePath: 'src/prompts/helpers.ts',
        line: 1,
        column: 17,
        endLine: 1,
        endColumn: 30
      }
    ])
  })

  it('ranks implementation files ahead of tests via ripgrep + tree-sitter', async () => {
    const files: Record<string, string> = {
      '/repo/src/utils.test.ts': 'function helperFn() {}\nhelperFn()\n',
      '/repo/src/utils.ts': '// helperFn\nexport function helperFn() { return 1 }\n',
      '/repo/docs/notes.md': 'helperFn'
    }
    const host: DefinitionSearchHost = {
      searchFiles: async () => ({
        files: [
          { filePath: '/repo/docs/notes.md', relativePath: 'docs/notes.md', matches: [] },
          { filePath: '/repo/src/utils.test.ts', relativePath: 'src/utils.test.ts', matches: [] },
          { filePath: '/repo/src/utils.ts', relativePath: 'src/utils.ts', matches: [] }
        ],
        totalMatches: 3,
        truncated: false
      }),
      pathsExist: async (paths) => paths.map(() => false),
      readFile: async (filePath) => (files[filePath] ? { content: files[filePath] } : null)
    }

    const results = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/app.ts',
        relativePath: 'src/app.ts',
        languageId: 'typescript',
        sourceText: 'helperFn()\n',
        lineText: 'helperFn()',
        lineNumber: 1,
        column: 3,
        symbolName: 'helperFn'
      },
      host
    )

    expect(results.map((r) => r.relativePath)).toEqual(['src/utils.ts', 'src/utils.test.ts'])
    expect(results[0]?.line).toBe(2)
  })

  it('does not resolve a PHP local variable to a same-named class property', async () => {
    const lineText = 'class A { public $name; function f() { $name = 1; echo $name; } }'
    const host: DefinitionSearchHost = {
      searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
      pathsExist: async (paths) => paths.map(() => false),
      readFile: async () => null
    }

    const results = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/A.php',
        relativePath: 'src/A.php',
        languageId: 'php',
        sourceText: `<?php\n${lineText}\n`,
        lineText,
        lineNumber: 2,
        column: lineText.lastIndexOf('$name') + 2,
        symbolName: '$name'
      },
      host
    )

    expect(results).toEqual([])
  })

  it('resolves a PHP class named like its one-segment namespace to the class only', async () => {
    const lineText = '$date = new Carbon();'
    const host: DefinitionSearchHost = {
      searchFiles: async () => ({ files: [], totalMatches: 0, truncated: false }),
      pathsExist: async (paths) => paths.map(() => false),
      readFile: async () => null
    }

    const results = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/Carbon.php',
        relativePath: 'src/Carbon.php',
        languageId: 'php',
        sourceText: `<?php\nnamespace Carbon;\nclass Carbon {}\n${lineText}\n`,
        lineText,
        lineNumber: 4,
        column: lineText.indexOf('Carbon') + 2,
        symbolName: 'Carbon'
      },
      host
    )

    expect(results.map((r) => r.line)).toEqual([3])
  })
})

describe('re-export declarations vs local imports', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
  })

  const files: Record<string, string> = {
    '/repo/src/live.ts': 'export function pay() {\n  return "live"\n}\n',
    '/repo/src/old.ts': '// legacy\nexport function pay() {\n  return "old"\n}\n',
    '/repo/src/types.ts': 'export interface Invoice {\n  id: string\n}\n',
    '/repo/src/math.ts': [
      'export const add = (a: number, b: number) => a + b',
      'export const sum = (a: number, b: number) => add(a, b)'
    ].join('\n'),
    '/repo/src/widget.ts': 'const x = 1\nexport default function Widget() {\n  return x\n}\n'
  }
  const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
  const host: DefinitionSearchHost = {
    searchFiles,
    pathsExist: async (paths) => paths.map((p) => p in files),
    readFile: async (filePath) => (files[filePath] ? { content: files[filePath] } : null)
  }
  const resolveAt = (
    sourceText: string,
    lineNumber: number,
    symbolName: string,
    column?: number
  ) => {
    const lineText = sourceText.split('\n')[lineNumber - 1] ?? ''
    return resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/index.ts',
        relativePath: 'src/index.ts',
        languageId: 'typescript',
        sourceText,
        lineText,
        lineNumber,
        column: column ?? lineText.lastIndexOf(symbolName) + 1,
        symbolName
      },
      host
    )
  }

  const payBarrel = [
    `export { pay } from './old.js'`,
    `import { pay } from './live.js'`,
    'pay()'
  ].join('\n')

  it('binds the local name to the import, not an earlier re-export of the same name', () => {
    expect(findLocalSymbolImport(payBarrel, 'pay', 'ecmascript')).toEqual({
      specifier: './live.js',
      importedName: 'pay'
    })
  })

  it('resolves a call to the imported module and the re-export line to its own source', async () => {
    const fromCall = await resolveAt(payBarrel, 3, 'pay')
    expect(fromCall.map((t) => [t.relativePath, t.line])).toEqual([['src/live.ts', 1]])

    const fromReexport = await resolveAt(payBarrel, 1, 'pay')
    expect(fromReexport.map((t) => [t.relativePath, t.line])).toEqual([['src/old.ts', 2]])
    expect(searchFiles).not.toHaveBeenCalled()
  })

  it('navigates from type-only, renamed, and default re-export lines', async () => {
    const typeOnly = await resolveAt(`export type { Invoice } from './types.js'`, 1, 'Invoice')
    expect(typeOnly.map((t) => [t.relativePath, t.line])).toEqual([['src/types.ts', 1]])

    const renamed = await resolveAt(`export { add as sum } from './math.js'`, 1, 'sum')
    expect(renamed.map((t) => [t.relativePath, t.line])).toEqual([['src/math.ts', 1]])

    // Right edge of `sum`, on a line past the start of the bounded scan window.
    const deep = `//${'x'.repeat(10_000)}\nexport { add as sum } from './math.js'`
    expect((await resolveAt(deep, 2, 'sum', 20)).map((t) => [t.relativePath, t.line])).toEqual([
      ['src/math.ts', 1]
    ])

    const defaultReexport = await resolveAt(`export { default } from './widget.js'`, 1, 'default')
    expect(defaultReexport.map((t) => [t.relativePath, t.line])).toEqual([['src/widget.ts', 2]])

    const multiLine = ['export {', '  add,', '  pay', `} from './old.js'`].join('\n')
    expect((await resolveAt(multiLine, 3, 'pay')).map((t) => [t.relativePath, t.line])).toEqual([
      ['src/old.ts', 2]
    ])
    expect(searchFiles).not.toHaveBeenCalled()
  })

  it('navigates from the source symbol in aliased and overlapping re-export lines', async () => {
    const sourceOfAlias = await resolveAt(`export { add as sum } from './math.js'`, 1, 'add')
    expect(sourceOfAlias.map((t) => [t.relativePath, t.line])).toEqual([['src/math.ts', 1]])

    const sourceOfDefaultAlias = await resolveAt(
      `export { default as Widget } from './widget.js'`,
      1,
      'default'
    )
    expect(sourceOfDefaultAlias.map((t) => [t.relativePath, t.line])).toEqual([
      ['src/widget.ts', 2]
    ])

    const shadowedMultiLine = [
      'function add() {}',
      'export {',
      '  add as sum',
      `} from './math.js'`
    ].join('\n')
    const fromMultiLine = await resolveAt(shadowedMultiLine, 3, 'add')
    expect(fromMultiLine.map((t) => [t.relativePath, t.line])).toEqual([['src/math.ts', 1]])

    const overlapping = `export { add as sum, sum as total } from './math.js'`
    const firstSum = await resolveAt(overlapping, 1, 'sum', overlapping.indexOf('sum') + 1)
    const secondSum = await resolveAt(overlapping, 1, 'sum', overlapping.lastIndexOf('sum') + 1)
    expect(firstSum.map((t) => [t.relativePath, t.line])).toEqual([['src/math.ts', 1]])
    expect(secondSum.map((t) => [t.relativePath, t.line])).toEqual([['src/math.ts', 2]])

    const commaInComment = `export { add /* , */ as sum, sum as total } from './math.js'`
    const commentedFirstSum = await resolveAt(
      commaInComment,
      1,
      'sum',
      commaInComment.indexOf('sum') + 1
    )
    const commentedSecondSum = await resolveAt(
      commaInComment,
      1,
      'sum',
      commaInComment.lastIndexOf('sum') + 1
    )
    expect(commentedFirstSum.map((t) => [t.relativePath, t.line])).toEqual([['src/math.ts', 1]])
    expect(commentedSecondSum.map((t) => [t.relativePath, t.line])).toEqual([['src/math.ts', 2]])
    expect(searchFiles).not.toHaveBeenCalled()
  })
})

it('finds a declaration when the uses of its name alone fill the search cap', async () => {
  const uses = 'shop.Save(); Order.find; list.save!; $el(1);\n'.repeat(400)
  const files: Record<string, string> = {
    '/repo/a.cs': uses,
    '/repo/a.js': uses,
    '/repo/a.rb': uses,
    '/repo/z.cs': 'class Shop\n{\n  public async Task<int> Save(int id)\n  {\n  }\n}\n',
    '/repo/z.js': 'export const $el = 1\n',
    '/repo/z.rb': 'class Shop::Order\n  def self.find(id) = id\n  def save! = 1\nend\n'
  }
  const host: DefinitionSearchHost = {
    searchFiles: async ({ query, useRegex, caseSensitive, maxResults = 0 }) => {
      const pattern = new RegExp(useRegex ? query : escapeRegex(query), caseSensitive ? '' : 'i')
      const lines = Object.entries(files).flatMap(([filePath, text]) =>
        text.split('\n').map((lineContent, index) => ({ filePath, lineContent, line: index + 1 }))
      )
      const hits = lines.filter((line) => pattern.test(line.lineContent)).slice(0, maxResults)
      return {
        files: hits.map(({ filePath, ...hit }) => ({
          filePath,
          relativePath: filePath.slice('/repo/'.length),
          matches: [{ ...hit, column: 1, matchLength: 1 }]
        })),
        totalMatches: hits.length,
        truncated: hits.length === maxResults
      }
    },
    readFile: async (filePath) => ({ content: files[filePath] }),
    pathsExist: async (paths) => paths.map(() => false)
  }

  const declarations: [string, string, number][] = [
    ['Save', 'cs', 3],
    ['Order', 'rb', 1],
    ['find', 'rb', 2],
    ['save!', 'rb', 3],
    ['$el', 'js', 1]
  ]
  for (const [symbolName, extension, line] of declarations) {
    const [symbol] = await searchWorkspaceSymbols(
      { worktreePath: '/repo', query: symbolName },
      host
    )
    expect(symbol).toMatchObject({ name: symbolName, relativePath: `z.${extension}`, line })

    const caller = `caller.${extension}`
    const definitions = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: `/repo/${caller}`,
        relativePath: caller,
        languageId: '',
        sourceText: '',
        lineText: '',
        lineNumber: 1,
        column: 1,
        symbolName
      },
      host
    )
    expect(definitions).toMatchObject([{ relativePath: `z.${extension}`, line }])
  }
})
