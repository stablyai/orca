import { beforeEach, describe, expect, it, vi } from 'vitest'
import { keybindingMatchesAction } from '../../../../../shared/keybindings/matching'
import {
  areSameFilePaths,
  buildRipgrepExcludePattern,
  selectRankedCrossFileCandidates
} from './definition-candidate-ranking'
import { buildRelativeImportCandidates, normalizePosixUnderRoot } from './import-candidate-paths'
import { extractImportSpecifierAtColumn } from './import-path-resolver'
import { GRAMMAR_SPECS, type TreeSitterGrammarId } from './language-grammar-registry'
import { EditorNavigationHistory } from './navigation-history'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'
import {
  extractDeclarationSnippet,
  formatHoverMarkdownBlocks,
  resolveSymbolHoverPreview
} from './symbol-hover-resolver'
import { resolveSymbolReferences } from './symbol-references-resolver'
import {
  findAllDefinitionsInText,
  findIdentifierOccurrencesInText
} from './tree-sitter-document-queries'
import { findDefinitionsInText } from './tree-sitter-runtime'
import {
  buildTsconfigAliasCandidates,
  clearTsconfigPathsCache,
  loadWorktreeTsconfigPaths,
  parseTsconfigPathsJson
} from './tsconfig-paths-resolver'

describe('tsconfig-paths-resolver & path security', () => {
  beforeEach(() => {
    clearTsconfigPathsCache()
    clearDefinitionResolutionCache()
  })

  it('parses JSONC paths with longest-prefix precedence, preserves $id routes, and blocks traversal/absolute/null escapes', () => {
    const jsonc = `{
      // Single-line comment
      "compilerOptions": {
        "baseUrl": ".",
        "paths": {
          "@/*": ["./src/*"],
          "@/special/*": ["./src/special/*"],
          "@exact": ["./src/exact-entry.ts"],
          "@escape/*": ["../../../etc/*"],
          "@abs/*": ["/etc/*"],
        }
      }
    }`
    const parsed = parseTsconfigPathsJson(jsonc)
    expect(buildTsconfigAliasCandidates('@exact', parsed.config)[0]).toBe('src/exact-entry.ts')
    expect(buildTsconfigAliasCandidates('@/special/item', parsed.config)[0]).toBe(
      'src/special/item.ts'
    )
    expect(buildTsconfigAliasCandidates('@/routes/users.$&', parsed.config)).toContain(
      'src/routes/users.$&.ts'
    )
    expect(buildTsconfigAliasCandidates('@escape/passwd', parsed.config)).toEqual([])
    expect(buildTsconfigAliasCandidates('@abs/passwd', parsed.config)).toEqual([])
    expect(buildTsconfigAliasCandidates('@/../../etc/passwd', parsed.config)).toEqual([])
    expect(normalizePosixUnderRoot('/etc/passwd')).toBeNull()
    expect(normalizePosixUnderRoot('\\\\evil\\share\\x')).toBeNull()
    expect(normalizePosixUnderRoot('C:/Windows/System32')).toBeNull()
    expect(normalizePosixUnderRoot('src/a\0b.ts')).toBeNull()
    expect(buildRelativeImportCandidates('a.py', './etc/passwd', 'python')).toEqual([])

    const overlapping = parseTsconfigPathsJson(`{
      "compilerOptions": {
        "paths": {
          "@/*": ["./src/*"],
          "@/generated/*": ["./generated/*"]
        }
      }
    }`)
    const specificOnly = buildTsconfigAliasCandidates('@/generated/missing', overlapping.config)
    expect(specificOnly[0]).toBe('generated/missing.ts')
    expect(specificOnly.every((candidate) => candidate.startsWith('generated/'))).toBe(true)

    const badBase = parseTsconfigPathsJson(
      `{ "compilerOptions": { "baseUrl": "../../outside", "paths": { "@/*": ["./src/*"] } } }`
    )
    expect(badBase.config.rules).toEqual([])
  })

  it('merges 1-level extends and multiple references (including directory refs) and caps candidate count below 128', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{ "references": [{ "path": "./config/tsconfig.node.json" }, { "path": "./packages/web" }] }`,
      '/repo/config/tsconfig.node.json': `{ "compilerOptions": { "baseUrl": "..", "paths": { "@node/*": ["src/node/*"] } } }`,
      '/repo/packages/web/tsconfig.json': `{ "compilerOptions": { "paths": { "@web/*": ["./src/*"] } } }`
    }
    const config = await loadWorktreeTsconfigPaths('/repo', async (p) =>
      files[p] ? { content: files[p] } : null
    )
    expect(buildTsconfigAliasCandidates('@node/rpc', config)[0]).toBe('src/node/rpc.ts')
    expect(buildTsconfigAliasCandidates('@web/ui', config)[0]).toBe('packages/web/src/ui.ts')

    // Even with 8 fallback targets (8 * 16 = 128 raw), candidates stay capped at <= 64.
    const manyTargets = parseTsconfigPathsJson(
      JSON.stringify({
        compilerOptions: {
          paths: { '@m/*': ['a/*', 'b/*', 'c/*', 'd/*', 'e/*', 'f/*', 'g/*', 'h/*'] }
        }
      })
    ).config
    expect(buildTsconfigAliasCandidates('@m/x', manyTargets).length).toBeLessThanOrEqual(64)
  })

  it('keeps the broader alias of one referenced project beside the specific alias of another', async () => {
    const pathsConfig = (paths: Record<string, string[]>) =>
      JSON.stringify({ compilerOptions: { paths } })
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{ "references": [{ "path": "./packages/web" }, { "path": "./packages/tools" }, { "path": "./tsconfig.app.json" }, { "path": "./tsconfig.node.json" }] }`,
      '/repo/packages/web/tsconfig.json': pathsConfig({ '@/*': ['src/*'] }),
      '/repo/packages/tools/tsconfig.json': pathsConfig({ '@/generated/*': ['generated/*'] }),
      '/repo/tsconfig.app.json': pathsConfig({ '#/*': ['app/*'] }),
      '/repo/tsconfig.node.json': pathsConfig({ '#/config/*': ['config/*'] })
    }
    const config = await loadWorktreeTsconfigPaths('/repo', async (p) =>
      files[p] ? { content: files[p] } : null
    )
    expect(buildTsconfigAliasCandidates('@/generated/item', config)).toContain(
      'packages/web/src/generated/item.ts'
    )
    expect(buildTsconfigAliasCandidates('#/config/item', config)).toContain('app/config/item.ts')

    const bothAliases = { '@/*': ['src/*'], '@/generated/*': ['generated/*'] }
    const references = [{ path: './tsconfig.app.json' }, { path: './tsconfig.node.json' }]
    const generatedItemCandidates = async (projects: Record<string, unknown>) => {
      clearTsconfigPathsCache()
      const loaded = await loadWorktreeTsconfigPaths('/repo', async (p) =>
        projects[p] ? { content: JSON.stringify(projects[p]) } : null
      )
      return buildTsconfigAliasCandidates('@/generated/item', loaded)
    }
    const repeatedAcrossReferences = await generatedItemCandidates({
      '/repo/tsconfig.json': { references },
      '/repo/tsconfig.app.json': { compilerOptions: { paths: bothAliases } },
      '/repo/tsconfig.node.json': { compilerOptions: { paths: { '@/*': ['./src/*'] } } }
    })
    expect(repeatedAcrossReferences[0]).toBe('generated/item.ts')
    expect(repeatedAcrossReferences).toContain('src/generated/item.ts')

    const repeatedFromRoot = await generatedItemCandidates({
      '/repo/tsconfig.json': { references, compilerOptions: { paths: bothAliases } },
      '/repo/tsconfig.app.json': { compilerOptions: { paths: { '@/*': ['src/*'] } } }
    })
    expect(repeatedFromRoot).toContain('src/generated/item.ts')

    const inheritedByReference = await generatedItemCandidates({
      '/repo/tsconfig.json': { references },
      '/repo/tsconfig.app.json': { extends: './tsconfig.base.json' },
      '/repo/tsconfig.base.json': { compilerOptions: { paths: { '@/*': ['./src/*'] } } },
      '/repo/tsconfig.node.json': { compilerOptions: { paths: bothAliases } }
    })
    expect(inheritedByReference).toContain('src/generated/item.ts')

    const differentTargets = await generatedItemCandidates({
      '/repo/tsconfig.json': { references },
      '/repo/tsconfig.app.json': { compilerOptions: { paths: bothAliases } },
      '/repo/tsconfig.node.json': {
        compilerOptions: { paths: { '@/generated/*': ['./generated/*', './src/generated/*'] } }
      }
    })
    expect(differentTargets).toContain('src/generated/item.ts')

    const overriddenParent = await generatedItemCandidates({
      '/repo/tsconfig.json': {
        extends: './tsconfig.base.json',
        compilerOptions: { paths: bothAliases }
      },
      '/repo/tsconfig.base.json': { compilerOptions: { paths: { '@/*': ['src/*'] } } }
    })
    expect(overriddenParent.every((candidate) => candidate.startsWith('generated/'))).toBe(true)
  })

  it('expands TypeScript 5.5 ${configDir} in paths and baseUrl against the extending config', async () => {
    const parsed = parseTsconfigPathsJson(`{
      "compilerOptions": {
        "baseUrl": "\${configDir}/app",
        "paths": {
          "@/*": ["\${configDir}/src/*"],
          "@escape/*": ["\${configDir}/../../../etc/*"],
          "@bare/*": ["\${configDir}lib/*"]
        }
      }
    }`)
    expect(buildTsconfigAliasCandidates('@/utils/id', parsed.config)[0]).toBe('src/utils/id.ts')
    expect(buildTsconfigAliasCandidates('features/home', parsed.config)[0]).toBe(
      'app/features/home.ts'
    )
    expect(buildTsconfigAliasCandidates('@escape/passwd', parsed.config)).toEqual([])
    expect(buildTsconfigAliasCandidates('@bare/x', parsed.config)[0]).toBe('lib/x.ts')
    const catchAll = parseTsconfigPathsJson(
      `{ "compilerOptions": { "paths": { "*": ["*"] } } }`,
      'a/b'
    )
    expect(buildTsconfigAliasCandidates('${configDir}/../../etc', catchAll.config)[0]).toBe(
      'a/etc.ts'
    )

    clearTsconfigPathsCache()
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{
        "extends": "./config/tsconfig.base.json",
        "references": [{ "path": "./packages/web" }]
      }`,
      '/repo/config/tsconfig.base.json': `{
        "compilerOptions": {
          "paths": {
            "@shared/*": ["\${configDir}/src/shared/*"]
          }
        }
      }`,
      '/repo/packages/web/tsconfig.json': `{
        "compilerOptions": {
          "paths": {
            "@web/*": ["\${configDir}/src/*"]
          }
        }
      }`
    }
    const config = await loadWorktreeTsconfigPaths('/repo', async (filePath) =>
      files[filePath] ? { content: files[filePath] } : null
    )
    expect(buildTsconfigAliasCandidates('@shared/env', config)[0]).toBe('src/shared/env.ts')
    expect(buildTsconfigAliasCandidates('@web/app', config)[0]).toBe('packages/web/src/app.ts')
  })

  it('resolves tsconfig aliased imports and direct alias clicks without workspace search', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`,
      '/repo/src/utils/tokens.ts': `export function formatToken(t: string) { return t.trim() }\n`
    }
    const searchFiles = vi.fn(async () => ({
      files: [],
      totalMatches: 0,
      truncated: false
    }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }

    const source = `import { formatToken as fmt } from '@/utils/tokens'\nconst out = fmt('x')\n`
    const line1 = source.split('\n')[0]
    const directClick = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/app.ts',
        relativePath: 'src/app.ts',
        languageId: 'typescript',
        sourceText: source,
        lineText: line1,
        lineNumber: 1,
        column: line1.indexOf('tokens') + 1,
        symbolName: 'tokens'
      },
      host
    )
    expect(directClick).toHaveLength(1)
    expect(directClick[0]?.relativePath).toBe('src/utils/tokens.ts')

    const aliasedSymbol = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/app.ts',
        relativePath: 'src/app.ts',
        languageId: 'typescript',
        sourceText: source,
        lineText: `const out = fmt('x')`,
        lineNumber: 2,
        column: 13,
        symbolName: 'fmt'
      },
      host
    )
    expect(aliasedSymbol).toHaveLength(1)
    expect(aliasedSymbol[0]?.relativePath).toBe('src/utils/tokens.ts')
    expect(searchFiles).not.toHaveBeenCalled()
  })
})

describe('EditorNavigationHistory & keybinding invariants', () => {
  const loc = (
    filePath: string,
    line: number,
    column = 1,
    worktreeId = 'wt-1',
    mode: 'edit' | 'diff' = 'edit'
  ) => ({
    worktreeId,
    filePath,
    relativePath: filePath.replace(/^\/repo\//, ''),
    runtimeEnvironmentId: null,
    line,
    column,
    mode
  })

  it('coalesces nearby moves, preserves state.current on manual tab switch, and round-trips back/forward', () => {
    const history = new EditorNavigationHistory()
    history.record(loc('/repo/a.ts', 10, 4))
    history.record(loc('/repo/a.ts', 15, 2))
    expect(history.canGoBack('wt-1')).toBe(false)

    history.record(loc('/repo/a.ts', 40, 1))
    // User manually switches to tab B without clicking -> Back returns to a.ts:40 first!
    expect(history.back('wt-1', loc('/repo/b.ts', 1, 1))?.filePath).toBe('/repo/a.ts')
    expect(history.back('wt-1', loc('/repo/a.ts', 40, 1))?.line).toBe(15)
    expect(history.canGoBack('wt-1')).toBe(false)
    expect(history.canGoForward('wt-1')).toBe(true)

    expect(history.forward('wt-1', loc('/repo/a.ts', 15, 2))?.line).toBe(40)
    history.record(loc('/repo/c.ts', 1, 1), { forceNewEntry: true })
    expect(history.canGoForward('wt-1')).toBe(false)
  })

  it('isolates worktrees, caps stack size, restores depth on throw, and matches macOS Ctrl+- / Ctrl+Shift+-', () => {
    const history = new EditorNavigationHistory()
    for (let i = 1; i <= 80; i += 1) {
      history.record(loc(`/repo/f${i}.ts`, i, 1, 'wt-1'))
    }
    history.record(loc('/repo/other.ts', 1, 1, 'wt-2'))
    expect(history.canGoBack('wt-2')).toBe(false)

    let steps = 0
    while (history.back('wt-1')) {
      steps += 1
    }
    expect(steps).toBe(60)

    expect(() =>
      history.runRestoring(() => {
        history.record(loc('/repo/ignored.ts', 99, 1, 'wt-2'), { forceNewEntry: true })
        throw new Error('boom')
      })
    ).toThrow('boom')
    expect(history.isRestoring()).toBe(false)
    expect(history.canGoBack('wt-2')).toBe(false)

    // macOS Shift+- produces key '_' (`Underscore`) with code 'Minus'; must match editor.navigateForward.
    expect(
      keybindingMatchesAction(
        'editor.navigateBack',
        { ctrlKey: true, key: '-', code: 'Minus' },
        'darwin',
        {}
      )
    ).toBe(true)
    expect(
      keybindingMatchesAction(
        'editor.navigateForward',
        { ctrlKey: true, shiftKey: true, key: '_', code: 'Minus' },
        'darwin',
        {}
      )
    ).toBe(true)
  })
})

describe('Find References AST filtering (comments, strings, and keywords excluded)', () => {
  it('excludes comments, strings, and keywords while keeping real code, interpolations, and post-Unicode sites', async () => {
    const tsSource = [
      '// buildWidget in line comment',
      '/* buildWidget in block comment */',
      'const label = "buildWidget"',
      'const tpl = `prefix ${buildWidget()} buildWidget`',
      'const msg = "🚀 こんにちは" + buildWidget()',
      'export function buildWidget() { return 1 }'
    ].join('\n')

    const tsHits = await findIdentifierOccurrencesInText('typescript', tsSource, 'buildWidget')
    expect(tsHits.map((h) => h.line)).toEqual([4, 5, 6])
    const line5 = tsSource.split('\n')[4]
    expect(tsHits[1]?.column).toBe(line5.indexOf('buildWidget') + 1)

    // Keyword `from` in `import ... from` must NOT match; variable `from` MUST match.
    const kwSource = `import { x } from './mod'\nconst from = 1\nconsole.log(from)\n`
    const fromHits = await findIdentifierOccurrencesInText('typescript', kwSource, 'from')
    expect(fromHits.map((h) => h.line)).toEqual([2, 3])
  })

  it('honors includeDeclaration=false, anchors root excludes, and omits glob-meta exclude patterns safely', async () => {
    const searchFiles = vi.fn(async () => ({
      files: [
        {
          filePath: '/repo/src/consumer.ts',
          relativePath: 'src/consumer.ts',
          matches: [{ line: 3, column: 1, matchLength: 6, lineContent: 'runJob()' }]
        }
      ],
      totalMatches: 1,
      truncated: false
    }))
    const consumerSource = `// runJob comment\nconst s = "runJob"\nrunJob()\n`
    const hits = await resolveSymbolReferences(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/routes/[id]/job.ts',
        relativePath: 'src/routes/[id]/job.ts',
        languageId: 'typescript',
        sourceText: `export function runJob() {}\nrunJob()\n`,
        symbolName: 'runJob',
        includeDeclaration: false
      },
      {
        searchFiles,
        readFile: async () => ({ content: consumerSource })
      }
    )

    // Paths containing glob metacharacters omit excludePattern (Windows-safe; filtered in JS instead).
    expect(searchFiles).toHaveBeenCalledWith(
      expect.objectContaining({ excludePattern: undefined }),
      undefined
    )
    expect(hits).toEqual([
      expect.objectContaining({ relativePath: 'src/routes/[id]/job.ts', line: 2 }),
      expect.objectContaining({ relativePath: 'src/consumer.ts', line: 3 })
    ])
    // Root-level files are anchored with leading `/` so `src/index.ts` is NOT excluded.
    expect(buildRipgrepExcludePattern('index.ts', '/repo')).toBe('/index.ts')
    expect(buildRipgrepExcludePattern('src/routes/[id]/job.ts', '/repo')).toBeUndefined()
  })
})

describe('POSIX literal backslash in navigation paths', () => {
  it('folds separators only for a Windows worktree root', () => {
    expect(buildRipgrepExcludePattern('docs\\guide.ts', '/repo')).toBeUndefined()
    expect(buildRipgrepExcludePattern('docs\\guide.ts', 'C:\\repo')).toBe('/docs/guide.ts')

    expect(areSameFilePaths('/repo/docs\\guide.ts', '/repo/docs/guide.ts', '/repo')).toBe(false)
    expect(areSameFilePaths('/repo/docs\\guide.ts', '/repo/docs/guide.ts')).toBe(false)
    expect(areSameFilePaths('/repo/x.ts', 'repo/x.ts')).toBe(false)
    expect(areSameFilePaths('docs\\guide.ts', 'docs/guide.ts')).toBe(true)
    expect(
      areSameFilePaths('C:\\repo\\docs\\guide.ts', 'C:\\repo\\docs/guide.ts', 'C:\\repo')
    ).toBe(true)
  })

  it('keeps a literal backslash in a POSIX cross-file candidate path', () => {
    const candidate = (filePath: string, relativePath: string) => ({
      filePath,
      relativePath,
      matches: []
    })

    const posix = selectRankedCrossFileCandidates(
      [candidate('/repo/docs\\guide.ts', 'docs\\guide.ts')],
      '/repo/main.ts',
      'main.ts',
      '/repo',
      'ecmascript',
      'formatGuide',
      5
    )
    expect(posix.map((entry) => entry.relativePath)).toEqual(['docs\\guide.ts'])

    const windows = selectRankedCrossFileCandidates(
      [candidate('C:\\repo\\docs\\guide.ts', 'docs\\guide.ts')],
      'C:\\repo\\main.ts',
      'main.ts',
      'C:\\repo',
      'ecmascript',
      'formatGuide',
      5
    )
    expect(windows.map((entry) => entry.relativePath)).toEqual(['docs/guide.ts'])
  })
})

describe('Document Symbols (Cmd+Shift+O) across all 12 grammars', () => {
  const SAMPLES: Record<TreeSitterGrammarId, { code: string; expectedNames: string[] }> = {
    typescript: {
      code: `export interface Config { id: string; load(): void }\nexport type Options = { retries: number; reload(): void }\nexport function configure(options: { retry: boolean }) {}\nexport const runTask = () => { const localTmp = 1; return localTmp }\nexport const MAX_ITEMS = 10\n`,
      expectedNames: [
        'Config',
        'id',
        'load',
        'Options',
        'retries',
        'reload',
        'runTask',
        'MAX_ITEMS'
      ]
    },
    tsx: {
      code: `export function Card() { return <div /> }\nexport const Badge = () => <span />\n`,
      expectedNames: ['Card', 'Badge']
    },
    javascript: {
      code: `class Store { load() {} }\nfunction boot() {}\n`,
      expectedNames: ['Store', 'load', 'boot']
    },
    python: {
      code: `class Worker:\n    def run(self):\n        pass\ndef helper():\n    return 1\n`,
      expectedNames: ['Worker', 'run', 'helper']
    },
    go: {
      code: `package p\ntype Server struct{}\ntype Handler interface{}\ntype List[T any] struct{ items []T }\ntype ID int64\ntype Wrapped (struct{})\ntype Noted (/* doc */ struct{})\nfunc (s *Server) Start() {}\nfunc New() {}\n`,
      expectedNames: ['Server', 'Handler', 'List', 'ID', 'Wrapped', 'Noted', 'Start', 'New']
    },
    rust: {
      code: `pub struct Engine {}\nimpl Engine { pub fn start(&self) {} }\npub trait Runner { fn run(&self) {} }\npub fn init() {}\n`,
      expectedNames: ['Engine', 'start', 'Runner', 'run', 'init']
    },
    java: {
      code: `public class App { public void main() {} }\n`,
      expectedNames: ['App', 'main']
    },
    cpp: {
      code: `struct Vec { int x; };\nint add(int a, int b) { return a + b; }\n`,
      expectedNames: ['Vec', 'add']
    },
    csharp: {
      code: `public class Service { public void Run() {} }\n`,
      expectedNames: ['Service', 'Run']
    },
    ruby: {
      code: `class Client\n  DEFAULT_TIMEOUT = 30\n  def fetch\n  end\nend\n`,
      expectedNames: ['Client', 'fetch']
    },
    php: {
      code: `<?php\nnamespace App\\Sub;\nclass Repo { public string $name; public const LIMIT = 1; public function find() {} }\n`,
      expectedNames: ['App\\Sub', 'Repo', '$name', 'LIMIT', 'find']
    },
    bash: {
      code: `deploy() {\n  echo ok\n}\n`,
      expectedNames: ['deploy']
    }
  }

  it('extracts enclosing ranges across all 12 grammars, excludes local variables, and skips minified blobs', async () => {
    for (const spec of GRAMMAR_SPECS) {
      const sample = SAMPLES[spec.id]
      const symbols = await findAllDefinitionsInText(spec.id, sample.code)
      const names = symbols.map((s) => s.name)
      for (const expected of sample.expectedNames) {
        expect(names, `grammar ${spec.id}`).toContain(expected)
      }
      for (const sym of symbols) {
        expect(sym.rangeStartLine, `${spec.id}:${sym.name}`).toBeLessThanOrEqual(sym.line)
        expect(sym.rangeEndLine, `${spec.id}:${sym.name}`).toBeGreaterThanOrEqual(sym.endLine)
      }
    }

    const tsSymbols = await findAllDefinitionsInText('typescript', SAMPLES.typescript.code)
    expect(tsSymbols.find((s) => s.name === 'runTask')?.kind).toBe('function')
    expect(tsSymbols.find((s) => s.name === 'MAX_ITEMS')?.kind).toBe('constant')
    expect(tsSymbols.find((s) => s.name === 'localTmp')).toBeUndefined()
    expect(tsSymbols.find((s) => s.name === 'id')?.kind).toBe('property')
    expect(tsSymbols.find((s) => s.name === 'load')?.kind).toBe('method')
    expect(tsSymbols.find((s) => s.name === 'retries')?.kind).toBe('property')
    expect(tsSymbols.find((s) => s.name === 'reload')?.kind).toBe('method')
    expect(await findDefinitionsInText('typescript', SAMPLES.typescript.code, 'load')).toEqual([])
    // Object types in parameter annotations are not named declarations.
    expect(tsSymbols.find((s) => s.name === 'retry')).toBeUndefined()

    // Interface members fill capacity left by top-level declarations, never displace them.
    const crowdedTs = await findAllDefinitionsInText(
      'typescript',
      [
        'export interface Big { m0(): void; m1(): void; m2(): void }',
        ...Array.from({ length: 500 }, (_, i) => `export function f${i}() {}`),
        ''
      ].join('\n')
    )
    expect(crowdedTs).toHaveLength(500)
    expect(crowdedTs.some((s) => s.name === 'f498')).toBe(true)
    expect(crowdedTs.some((s) => s.name === 'm0')).toBe(false)

    const pySymbols = await findAllDefinitionsInText('python', SAMPLES.python.code)
    expect(pySymbols.find((s) => s.name === 'run')?.kind).toBe('method')

    const goKinds = new Map(
      (await findAllDefinitionsInText('go', SAMPLES.go.code)).map((s) => [s.name, s.kind])
    )
    expect(goKinds.get('Server')).toBe('struct')
    expect(goKinds.get('Handler')).toBe('interface')
    expect(goKinds.get('List')).toBe('struct')
    expect(goKinds.get('ID')).toBe('type')
    expect(goKinds.get('Wrapped')).toBe('struct')
    expect(goKinds.get('Noted')).toBe('struct')

    const rustSymbols = await findAllDefinitionsInText('rust', SAMPLES.rust.code)
    expect(rustSymbols.find((s) => s.name === 'start')?.kind).toBe('method')
    expect(rustSymbols.find((s) => s.name === 'run')?.kind).toBe('method')
    expect(rustSymbols.find((s) => s.name === 'init')?.kind).toBe('function')

    const phpSymbols = await findAllDefinitionsInText('php', SAMPLES.php.code)
    expect(phpSymbols.find((s) => s.name === 'App\\Sub')?.kind).toBe('module')
    expect(phpSymbols.find((s) => s.name === '$name')?.kind).toBe('property')

    const rbSymbols = await findAllDefinitionsInText('ruby', SAMPLES.ruby.code)
    expect(rbSymbols.find((s) => s.name === 'DEFAULT_TIMEOUT')?.kind).toBe('constant')

    // Minified single-line bundles (>4,000 chars on line 1) are skipped immediately.
    const minified = `const a=1;${'function f(){return 1;}'.repeat(250)}`
    expect(await findAllDefinitionsInText('javascript', minified)).toEqual([])
  })

  it('lists Rust and C++ union types in the document outline', async () => {
    const rust = await findAllDefinitionsInText('rust', 'pub union Bits { int: u32, float: f32 }\n')
    expect(rust.map((s) => `${s.name}:${s.kind}`)).toEqual(['Bits:struct'])

    const cpp = await findAllDefinitionsInText(
      'cpp',
      'union Value { int i; float f; };\nunion Value *p;\n'
    )
    expect(cpp.map((s) => `${s.name}:${s.kind}`)).toEqual([
      'Value:struct',
      'i:property',
      'f:property',
      'p:variable'
    ])
  })

  it('lists Rust trait associated types in the document outline', async () => {
    const src = [
      'trait Store {',
      '    type Item;',
      '    type Output: Clone;',
      '    fn get(&self) -> Self::Item;',
      '}',
      ''
    ].join('\n')
    await expect(
      findAllDefinitionsInText('rust', src).then((symbols) =>
        symbols.map((s) => `${s.name}:${s.kind}`)
      )
    ).resolves.toEqual(['Store:interface', 'Item:type', 'Output:type', 'get:method'])
    // A bare `Item` never names the trait member, so it must not win over an imported type.
    expect(await findDefinitionsInText('rust', src, 'Item')).toEqual([])
  })

  it('lists Rust struct fields as outline-only properties', async () => {
    const src = [
      'pub struct Config {',
      '    pub name: String,',
      '    count: usize,',
      '    items: Vec<String>,',
      '}',
      '',
      'impl Config {',
      '    fn save(&self) {}',
      '}',
      '',
      'enum E { V { hidden: u8 } }',
      ''
    ].join('\n')
    const symbols = await findAllDefinitionsInText('rust', src)
    expect(symbols.map((s) => `${s.name}:${s.kind}`)).toEqual([
      'Config:struct',
      'name:property',
      'count:property',
      'items:property',
      'save:method',
      'E:enum',
      'V:constant'
    ])
    expect(symbols.filter((s) => s.kind === 'property').every((s) => s.outlineOnly)).toBe(true)
  })
})

describe('Honest Definition-Signature Hover & Markdown injection safety', () => {
  beforeEach(() => {
    clearDefinitionResolutionCache()
  })

  it('extracts multi-line signatures, bounds huge lines, and escapes Markdown beacons & fence breakouts', () => {
    const src = [
      '/**',
      ' * Computes a weighted score.',
      ' * @param value raw input',
      ' */',
      '@memoize',
      'export function computeScore(',
      '  value: number,',
      '  weight = 1',
      '): number {',
      '  return value * weight',
      '}'
    ].join('\n')
    const snippet = extractDeclarationSnippet(src, 6)
    expect(snippet?.docComment).toBe('Computes a weighted score.\n@param value raw input')
    expect(snippet?.signature).toBe(
      ['export function computeScore(', '  value: number,', '  weight = 1', '): number'].join('\n')
    )

    // Huge single-line declaration is strictly bounded.
    const huge = `export const X = "${'a'.repeat(5000)}"`
    expect(extractDeclarationSnippet(huge, 1)?.signature.length ?? 0).toBeLessThanOrEqual(610)

    // Security invariant: 4-backtick breakout, remote images, SMB beacons, and snake_case paths are neutralized.
    const blocks = formatHoverMarkdownBlocks({
      signature: 'export const x = "````\\n![b](https://evil/x)\\n````"',
      docComment:
        '![beacon](https://evil.example/img) ![smb](file://attacker/share) [click](https://phish)',
      locationLabel: 'src/my_module/*![x](https://evil)*.ts:10',
      fenceLanguage: 'typescript\n![bad](https://evil)'
    })
    // Dynamic fence uses >=5 backticks and strips invalid fence language.
    expect(blocks[0].startsWith('`````\n')).toBe(true)
    expect(blocks[0].endsWith('\n`````')).toBe(true)
    // Escaped docComment and locationLabel cannot render raw Markdown images/links or mangle underscores.
    expect(blocks[1]).toContain('\\!\\[beacon\\]\\(https://evil\\.example/img\\)')
    expect(blocks[2]).toContain('my\\_module')
    expect(blocks[2]).toContain('\\!\\[x\\]')
  })

  it('returns hover for imported symbols while skipping keywords, comments, own declarations, and workspace ripgrep', async () => {
    const files: Record<string, string> = {
      '/repo/src/math.ts': [
        '/** Adds two integers. */',
        'export function sumPair(a: number, b: number): number {',
        '  return a + b',
        '}'
      ].join('\n')
    }
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }

    const caller = `import { sumPair } from './math'\n// sumPair comment\nexport function localFn() { return sumPair(1, 2) }\n`
    const hover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/app.ts',
        relativePath: 'src/app.ts',
        languageId: 'typescript',
        sourceText: caller,
        lineText: `export function localFn() { return sumPair(1, 2) }`,
        lineNumber: 3,
        column: 37,
        symbolName: 'sumPair'
      },
      host,
      () => 'typescript'
    )
    expect(hover).toEqual({
      signature: 'export function sumPair(a: number, b: number): number',
      docComment: 'Adds two integers.',
      locationLabel: 'src/math.ts:2',
      fenceLanguage: 'typescript'
    })

    // Keyword `return`, comment word `sumPair`, and own declaration `localFn` all return null and NEVER call searchFiles.
    const onKeyword = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/app.ts',
        relativePath: 'src/app.ts',
        languageId: 'typescript',
        sourceText: caller,
        lineText: `export function localFn() { return sumPair(1, 2) }`,
        lineNumber: 3,
        column: 30,
        symbolName: 'return'
      },
      host,
      () => 'typescript'
    )
    const onComment = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/app.ts',
        relativePath: 'src/app.ts',
        languageId: 'typescript',
        sourceText: caller,
        lineText: `// sumPair comment`,
        lineNumber: 2,
        column: 5,
        symbolName: 'sumPair'
      },
      host,
      () => 'typescript'
    )
    const onSelfDecl = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/app.ts',
        relativePath: 'src/app.ts',
        languageId: 'typescript',
        sourceText: caller,
        lineText: `export function localFn() { return sumPair(1, 2) }`,
        lineNumber: 3,
        column: 18,
        symbolName: 'localFn'
      },
      host,
      () => 'typescript'
    )
    expect(onKeyword).toBeNull()
    expect(onComment).toBeNull()
    expect(onSelfDecl).toBeNull()
    expect(searchFiles).not.toHaveBeenCalled()
  })
})

describe('CodeRabbit #64602 polish invariants', () => {
  it('prioritizes extensionless C++ headers, ignores comment apostrophes, and scopes destructuring declarations', async () => {
    expect(buildRelativeImportCandidates('src/main.cpp', './MyHeader', 'cpp')[0]).toBe(
      'src/MyHeader'
    )

    const lineWithComment = `import x from './real' // don't break`
    expect(
      extractImportSpecifierAtColumn(
        lineWithComment,
        lineWithComment.indexOf('real') + 1,
        'ecmascript'
      )?.specifier
    ).toBe('./real')
    expect(
      extractImportSpecifierAtColumn(
        lineWithComment,
        lineWithComment.indexOf('break') + 1,
        'ecmascript'
      )
    ).toBeNull()

    const tsCode = `let a = 0;\n({ a } = obj);\nconst { b } = obj;\n`
    const aSites = await findDefinitionsInText('typescript', tsCode, 'a')
    expect(aSites.map((s) => s.line)).toEqual([1])
    const bSites = await findDefinitionsInText('typescript', tsCode, 'b')
    expect(bSites.map((s) => s.line)).toEqual([3])
  })
})
