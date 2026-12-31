import { beforeEach, describe, expect, it } from 'vitest'
import {
  buildPackageSubpathCandidates,
  clearPackageSubpathImportsCache,
  parsePackageSubpathImportsJson
} from './package-subpath-imports-resolver'
import { clearDefinitionResolutionCache } from './symbol-definition-resolver'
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
          '#/*': './src/*',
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
    expect(buildPackageSubpathCandidates('#/lib/format', config)[0]).toBe(
      'packages/web/src/lib/format.ts'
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
})
