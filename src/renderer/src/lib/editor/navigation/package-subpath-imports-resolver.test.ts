import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildPackageSubpathCandidates,
  clearPackageSubpathImportsCache,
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

    // Nested `null` exclusions, unreachable keys after `default: null`, external targets, trailing-slash prefix mappings, and empty wildcard captures.
    const edgeConfig = parsePackageSubpathImportsJson(
      JSON.stringify({
        imports: {
          '#*': './src/*.ts',
          '#blocked-arr': [null, './src/nope.ts'],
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
})
