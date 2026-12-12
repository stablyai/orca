import { beforeEach, describe, expect, it, vi } from 'vitest'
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

    // Multi-line parenthesized Python relative import with inline comment and alias.
    const pyMultiLine = [
      'from ..core.helpers import (',
      '    build_index as make_idx,  # alias',
      ')'
    ].join('\n')
    expect(findLocalSymbolImport(pyMultiLine, 'make_idx', 'python')).toEqual({
      specifier: '..core.helpers',
      importedName: 'build_index'
    })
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
})
