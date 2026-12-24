import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildPackageSubpathCandidates,
  clearPackageSubpathImportsCache,
  loadNearestPackageSubpathImports,
  parsePackageSubpathImportsJson
} from './package-subpath-imports-resolver'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'
import { resolveSymbolHoverPreview } from './symbol-hover-resolver'
import { clearTsconfigPathsCache } from './tsconfig-paths-resolver'

describe('package.json #subpath imports resolution', () => {
  beforeEach(() => {
    clearPackageSubpathImportsCache()
    clearTsconfigPathsCache()
    clearDefinitionResolutionCache()
  })

  it('resolves exact, wildcard, conditional, and fallback targets while blocking null exclusions and package escapes', () => {
    const config = parsePackageSubpathImportsJson(
      JSON.stringify({
        imports: {
          '#config': {
            types: './src/config.ts',
            import: './dist/config.js',
            default: './src/fallback.js'
          },
          '#utils/*': ['./src/utils/*.js', './src/shared/*'],
          '#internal/*': './src/internal/*.ts',
          '#internal/secret': null,
          '#escape/*': './src/*',
          '#bad-parent': '../outside.ts',
          '#bad-abs': '/etc/passwd'
        }
      }),
      'packages/web'
    )

    expect(buildPackageSubpathCandidates('#config', config)[0]).toBe('packages/web/src/config.ts')
    expect(buildPackageSubpathCandidates('#utils/format', config)).toContain(
      'packages/web/src/utils/format.ts'
    )
    expect(buildPackageSubpathCandidates('#utils/format', config)).toContain(
      'packages/web/src/shared/format.ts'
    )
    // Explicit `null` exclusion shadows the broader `#internal/*` wildcard rule.
    expect(buildPackageSubpathCandidates('#internal/secret', config)).toEqual([])
    expect(buildPackageSubpathCandidates('#internal/helper', config)[0]).toBe(
      'packages/web/src/internal/helper.ts'
    )
    // Package traversal, subtree escape, percent-encoded dots/slashes, backslashes, and trailing-slash sibling leaks are rejected; `$&` stays literal.
    expect(buildPackageSubpathCandidates('#escape/../../secret', config)).toEqual([])
    expect(buildPackageSubpathCandidates('#utils/../secret', config)).toEqual([])
    expect(buildPackageSubpathCandidates('#utils/%2e%2e/secret', config)).toEqual([])
    expect(buildPackageSubpathCandidates('#utils/a%2fb', config)).toEqual([])
    expect(buildPackageSubpathCandidates('#utils/a\\b', config)).toEqual([])
    expect(buildPackageSubpathCandidates('#bad-parent', config)).toEqual([])
    expect(buildPackageSubpathCandidates('#bad-abs', config)).toEqual([])
    expect(buildPackageSubpathCandidates('#utils/$&route', config)[0]).toBe(
      'packages/web/src/utils/$&route.js'
    )

    // Nested `null` exclusions, null-only arrays, array fallbacks after `null`, unreachable keys after `default: null`, external targets, trailing-slash prefix mappings, and empty wildcard captures.
    const edgeConfig = parsePackageSubpathImportsJson(
      JSON.stringify({
        imports: {
          '#*': './src/*.ts',
          '#blocked-arr': [null],
          '#null-array-fallback': [null, './src/fallback.ts'],
          '#blocked-cond': { default: null, import: './src/unreachable.ts' },
          '#blocked-import': { import: null, default: './src/fallback.ts' },
          '#browser-null-node': { browser: null, default: './src/node-only.ts' },
          '#ext-dep': 'lodash',
          '#legacy/': './src/legacy/',
          '#dir/*': './src/dir/*'
        }
      }),
      'packages/web'
    )
    expect(buildPackageSubpathCandidates('#blocked-arr', edgeConfig)).toEqual([])
    expect(buildPackageSubpathCandidates('#null-array-fallback', edgeConfig)[0]).toBe(
      'packages/web/src/fallback.ts'
    )
    expect(buildPackageSubpathCandidates('#blocked-cond', edgeConfig)).toEqual([])
    expect(buildPackageSubpathCandidates('#blocked-import', edgeConfig)).toEqual([])
    expect(buildPackageSubpathCandidates('#browser-null-node', edgeConfig)[0]).toBe(
      'packages/web/src/node-only.ts'
    )
    expect(buildPackageSubpathCandidates('#ext-dep', edgeConfig)).toEqual([])
    expect(buildPackageSubpathCandidates('#legacy/foo', edgeConfig)[0]).toBe(
      'packages/web/src/legacy/foo.ts'
    )
    // Empty capture `#dir/` must only probe index files inside `src/dir/`, never sibling `src/dir.ts`.
    expect(buildPackageSubpathCandidates('#dir/', edgeConfig)).not.toContain(
      'packages/web/src/dir.ts'
    )
    expect(buildPackageSubpathCandidates('#dir/', edgeConfig)).toContain(
      'packages/web/src/dir/index.ts'
    )
  })

  it('resolves package.json #imports saved with a UTF-8 BOM', async () => {
    const files: Record<string, string> = {
      '/repo/package.json': `\uFEFF${JSON.stringify({ imports: { '#lib/*': './src/lib/*.ts' } })}`,
      '/repo/src/lib/format.ts':
        'export function formatLabel(value: string) { return value.trim() }\n'
    }
    const host: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }
    const source = `import { formatLabel } from '#lib/format'\nformatLabel('x')\n`
    const targets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/app.ts',
        relativePath: 'src/app.ts',
        languageId: 'typescript',
        sourceText: source,
        lineText: `formatLabel('x')`,
        lineNumber: 2,
        column: 2,
        symbolName: 'formatLabel',
        disableWorkspaceSearch: true
      },
      host
    )
    expect(targets.map((t) => `${t.relativePath}:${t.line}`)).toEqual(['src/lib/format.ts:1'])
  })

  it('does not fall back to tsconfig.json paths when package.json explicitly excludes a subpath with null', async () => {
    const files: Record<string, string> = {
      '/repo/package.json': JSON.stringify({
        imports: { '#internal/*': './src/internal/*.ts', '#internal/secret': null }
      }),
      '/repo/tsconfig.json': JSON.stringify({
        compilerOptions: { paths: { '#internal/*': ['./src/internal/*'] } }
      }),
      '/repo/src/internal/secret.ts': 'export const SECRET = 1\n',
      '/repo/src/app.ts': `import { SECRET } from '#internal/secret'\nexport const x = SECRET\n`
    }
    const host: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }
    const targets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/src/app.ts',
        relativePath: 'src/app.ts',
        languageId: 'typescript',
        sourceText: files['/repo/src/app.ts'],
        lineText: `import { SECRET } from '#internal/secret'`,
        lineNumber: 1,
        column: 30,
        symbolName: 'secret',
        disableWorkspaceSearch: true
      },
      host
    )
    expect(targets).toEqual([])
  })

  it('navigates symbols, barrel re-exports, hover docs, and quoted specifiers through nearest monorepo package.json without ripgrep', async () => {
    const files: Record<string, string> = {
      '/repo/package.json': JSON.stringify({
        imports: { '#lib/*': './root-lib/*' }
      }),
      '/repo/packages/app/package.json': JSON.stringify({
        imports: {
          '#lib/*': {
            import: './src/lib/*.js',
            default: './src/lib/*'
          }
        }
      }),
      '/repo/packages/app/src/lib/index.ts': `export { TRACES_SAMPLE_RATE } from './tracing'\n`,
      '/repo/packages/app/src/lib/tracing.ts': [
        '/** Default trace sampling rate. */',
        'export const TRACES_SAMPLE_RATE = 0.25',
        ''
      ].join('\n'),
      '/repo/packages/app/src/instrumentation.ts': [
        `import { TRACES_SAMPLE_RATE } from '#lib/index'`,
        'export const rate = TRACES_SAMPLE_RATE',
        ''
      ].join('\n')
    }
    const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
    const host: DefinitionSearchHost = {
      searchFiles,
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }

    // 1. Go to Definition on imported symbol follows `#lib/index` -> barrel -> `tracing.ts` with zero ripgrep!
    const symTargets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/packages/app/src/instrumentation.ts',
        relativePath: 'packages/app/src/instrumentation.ts',
        languageId: 'typescript',
        sourceText: files['/repo/packages/app/src/instrumentation.ts'],
        lineText: 'export const rate = TRACES_SAMPLE_RATE',
        lineNumber: 2,
        column: 25,
        symbolName: 'TRACES_SAMPLE_RATE'
      },
      host
    )
    expect(symTargets.map((t) => `${t.relativePath}:${t.line}`)).toEqual([
      'packages/app/src/lib/tracing.ts:2'
    ])
    expect(searchFiles).not.toHaveBeenCalled()

    // 2. Hover preview resolves doc comment & signature across `#lib/index` + barrel!
    const hover = await resolveSymbolHoverPreview(
      {
        worktreePath: '/repo',
        filePath: '/repo/packages/app/src/instrumentation.ts',
        relativePath: 'packages/app/src/instrumentation.ts',
        languageId: 'typescript',
        sourceText: files['/repo/packages/app/src/instrumentation.ts'],
        lineText: 'export const rate = TRACES_SAMPLE_RATE',
        lineNumber: 2,
        column: 25,
        symbolName: 'TRACES_SAMPLE_RATE'
      },
      host,
      () => 'typescript'
    )
    expect(hover?.locationLabel).toBe('packages/app/src/lib/tracing.ts:2')
    expect(hover?.docComment).toBe('Default trace sampling rate.')

    // 3. Direct Cmd/Ctrl+Click on `'#lib/index'` opens the barrel file at line 1!
    const specTargets = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/packages/app/src/instrumentation.ts',
        relativePath: 'packages/app/src/instrumentation.ts',
        languageId: 'typescript',
        sourceText: files['/repo/packages/app/src/instrumentation.ts'],
        lineText: `import { TRACES_SAMPLE_RATE } from '#lib/index'`,
        lineNumber: 1,
        column: 40,
        symbolName: 'lib'
      },
      host
    )
    expect(specTargets.map((t) => `${t.relativePath}:${t.line}`)).toEqual([
      'packages/app/src/lib/index.ts:1'
    ])
  })

  it('ranks the requested module branch before the other one and keeps explicit null exclusions', () => {
    const imports = JSON.stringify({
      imports: {
        '#billing': { import: './src/billing.mjs', require: './src/billing.cjs' },
        '#legacy': { require: './src/legacy.cjs' },
        '#esm-only': { require: null, import: './src/esm.mjs' }
      }
    })
    const importConfig = parsePackageSubpathImportsJson(imports, '', 'import')
    const requireConfig = parsePackageSubpathImportsJson(imports, '', 'require')

    const importCandidates = buildPackageSubpathCandidates('#billing', importConfig)
    const requireCandidates = buildPackageSubpathCandidates('#billing', requireConfig)
    expect(importCandidates.indexOf('src/billing.mjs')).toBeGreaterThanOrEqual(0)
    expect(importCandidates.indexOf('src/billing.mjs')).toBeLessThan(
      importCandidates.indexOf('src/billing.cjs')
    )
    expect(requireCandidates.indexOf('src/billing.cjs')).toBeGreaterThanOrEqual(0)
    expect(requireCandidates.indexOf('src/billing.cjs')).toBeLessThan(
      requireCandidates.indexOf('src/billing.mjs')
    )
    expect(buildPackageSubpathCandidates('#legacy', importConfig)).toContain('src/legacy.cjs')
    // An explicit `null` for the requested condition stays an exclusion instead of falling back.
    expect(buildPackageSubpathCandidates('#esm-only', requireConfig)).toEqual([])
  })

  it('navigates require() and import specifiers to their own condition branch from one cached package.json', async () => {
    const files: Record<string, string> = {
      '/repo/package.json': JSON.stringify({
        imports: {
          '#billing': { import: './src/billing-esm.ts', require: './src/billing-cjs.ts' },
          '#legacy': { require: './src/legacy.ts' },
          '#unbuilt': { import: './dist/unbuilt.mjs', require: './src/unbuilt.ts' }
        }
      }),
      '/repo/src/billing-esm.ts': 'export const esm = 1\n',
      '/repo/src/billing-cjs.ts': 'export const cjs = 1\n',
      '/repo/src/legacy.ts': 'export const legacy = 1\n',
      '/repo/src/unbuilt.ts': 'export const unbuilt = 1\n',
      '/repo/src/app.ts': ''
    }
    const host: DefinitionSearchHost = {
      searchFiles: vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false })),
      readFile: async (p) => (files[p] ? { content: files[p] } : null),
      pathsExist: async (paths) => paths.map((p) => p in files)
    }
    const resolveAt = async (lineText: string) => {
      const targets = await resolveSymbolDefinitions(
        {
          worktreePath: '/repo',
          filePath: '/repo/src/app.ts',
          relativePath: 'src/app.ts',
          languageId: 'typescript',
          sourceText: lineText,
          lineText,
          lineNumber: 1,
          column: lineText.indexOf("'#") + 3,
          symbolName: 'billing',
          disableWorkspaceSearch: true
        },
        host
      )
      return targets.map((t) => t.relativePath)
    }

    // Import first, then require from the same package.json: a mode-less cache key would reuse the import branch.
    expect(await resolveAt(`import { esm } from '#billing'`)).toEqual(['src/billing-esm.ts'])
    expect(await resolveAt(`const b = require('#billing')`)).toEqual(['src/billing-cjs.ts'])
    expect(await resolveAt(`import { legacy } from '#legacy'`)).toEqual(['src/legacy.ts'])
    // The import target is missing on disk, so navigation falls back to the require target.
    expect(await resolveAt(`import { unbuilt } from '#unbuilt'`)).toEqual(['src/unbuilt.ts'])
  })

  it('retries after a transient package.json stat or read failure instead of caching the miss', async () => {
    const files: Record<string, string> = {
      '/repo/package.json': JSON.stringify({ imports: { '#lib/*': './src/lib/*.ts' } })
    }
    let failStat = true
    let failRead = true
    const pathsExist = async (paths: string[]) => {
      if (failStat) {
        failStat = false
        throw new Error('transient stat error')
      }
      return paths.map((p) => p in files)
    }
    const readFile = async (p: string) => {
      if (failRead) {
        failRead = false
        throw new Error('transient read error')
      }
      return files[p] ? { content: files[p] } : null
    }
    const load = () => loadNearestPackageSubpathImports('/repo', 'src/app.ts', pathsExist, readFile)

    expect(await load()).toBeNull()
    expect(await load()).toBeNull()
    const recovered = await load()
    expect(recovered?.pkgDirRel).toBe('')
    expect(buildPackageSubpathCandidates('#lib/format', recovered!)[0]).toBe('src/lib/format.ts')
  })
})
