import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isConfirmedMissingFileError } from './monaco-navigation-context'
import { clearDefinitionResolutionCache } from './symbol-definition-resolver'
import {
  buildTsconfigAliasCandidates,
  clearTsconfigPathsCache,
  loadWorktreeTsconfigPaths
} from './tsconfig-paths-resolver'
import { selectOwningProjectsForFile } from './tsconfig-project-ownership'

describe('tsconfig project loader invariants', () => {
  beforeEach(() => {
    clearTsconfigPathsCache()
    clearDefinitionResolutionCache()
  })

  it('keeps alias and baseUrl lookup isolated to the owning project', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{
        "compilerOptions": {
          "baseUrl": ".",
          "paths": { "@shared/*": ["./root-shared/*"] }
        },
        "references": [{ "path": "./apps/web" }, { "path": "./apps/admin" }]
      }`,
      '/repo/apps/web/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@web-only/*": ["./src/*"] } }
      }`,
      '/repo/apps/admin/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`,
      '/repo/apps/ext/tsconfig.json': `{
        "extends": "../../tsconfig.json",
        "include": ["src"]
      }`
    }
    const readFile = async (p: string) => (p in files ? { content: files[p] } : null)
    const config = await loadWorktreeTsconfigPaths('/repo', readFile)
    expect(buildTsconfigAliasCandidates('@web-only/x', config, 'apps/admin/src/page.ts')).toEqual(
      []
    )
    expect(buildTsconfigAliasCandidates('@shared/x', config, 'apps/admin/src/page.ts')).toEqual([])
    expect(buildTsconfigAliasCandidates('features/home', config, 'apps/admin/src/page.ts')).toEqual(
      []
    )

    files['/repo/tsconfig.json'] = `{
      "compilerOptions": {
        "baseUrl": ".",
        "paths": { "@shared/*": ["./root-shared/*"] }
      },
      "references": [{ "path": "./apps/ext" }]
    }`
    clearTsconfigPathsCache()
    const extended = await loadWorktreeTsconfigPaths('/repo', readFile)
    expect(buildTsconfigAliasCandidates('@shared/x', extended, 'apps/ext/src/page.ts')[0]).toBe(
      'root-shared/x.ts'
    )
  })

  it('selects only the single best-matching alias rule inside an owning project', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": {
          "paths": {
            "@/special": ["./exact/special"],
            "@/*": ["./src/*"]
          }
        }
      }`
    }
    const config = await loadWorktreeTsconfigPaths('/repo', async (p) =>
      p in files ? { content: files[p] } : null
    )
    const candidates = buildTsconfigAliasCandidates('@/special', config, 'src/main.ts')
    expect(candidates.length).toBeGreaterThan(0)
    expect(candidates.every((path) => path.startsWith('exact/special'))).toBe(true)
  })

  it('checks nearer configs before accepting a farther cached ancestor', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{ "files": [] }`,
      '/repo/apps/admin/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`,
      '/repo/apps/admin/src/special/tsconfig.json': `{
        "include": ["."],
        "compilerOptions": { "paths": { "@/*": ["./local/*"] } }
      }`
    }
    const readFile = async (p: string) => (p in files ? { content: files[p] } : null)
    const probePathsExist = vi.fn(async (paths: string[]) => paths.map((p) => p in files))

    const farther = await loadWorktreeTsconfigPaths('/repo', readFile, 'local', {
      importerRelativePath: 'apps/admin/src/other/page.ts',
      probePathsExist
    })
    expect(buildTsconfigAliasCandidates('@/util', farther, 'apps/admin/src/other/page.ts')[0]).toBe(
      'apps/admin/src/util.ts'
    )

    // Existing-but-uncached nearer config must not fall back to the farther cached ancestor during passive hover.
    const passiveExistingUncached = await loadWorktreeTsconfigPaths('/repo', readFile, 'local', {
      importerRelativePath: 'apps/admin/src/special/page.ts',
      probePathsExist,
      passive: true
    })
    expect(
      buildTsconfigAliasCandidates(
        '@/util',
        passiveExistingUncached,
        'apps/admin/src/special/page.ts'
      )
    ).toEqual([])
    expect(passiveExistingUncached.incomplete).toBe(true)

    // Nonexistent nearer configs already confirmed missing allow passive reuse of the farther cached owner.
    const probesBeforeMissing = probePathsExist.mock.calls.length
    const passiveAfterMissing = await loadWorktreeTsconfigPaths('/repo', readFile, 'local', {
      importerRelativePath: 'apps/admin/src/only.ts',
      probePathsExist,
      passive: true
    })
    expect(
      buildTsconfigAliasCandidates('@/util', passiveAfterMissing, 'apps/admin/src/only.ts')[0]
    ).toBe('apps/admin/src/util.ts')
    expect(passiveAfterMissing.incomplete).toBeFalsy()
    expect(probePathsExist).toHaveBeenCalledTimes(probesBeforeMissing)

    const nearer = await loadWorktreeTsconfigPaths('/repo', readFile, 'local', {
      importerRelativePath: 'apps/admin/src/special/page.ts',
      probePathsExist
    })
    expect(
      buildTsconfigAliasCandidates('@/util', nearer, 'apps/admin/src/special/page.ts')[0]
    ).toBe('apps/admin/src/special/local/util.ts')

    const passive = await loadWorktreeTsconfigPaths('/repo', readFile, 'local', {
      importerRelativePath: 'apps/admin/src/unprobed/page.ts',
      probePathsExist,
      passive: true
    })
    expect(
      buildTsconfigAliasCandidates('@/util', passive, 'apps/admin/src/unprobed/page.ts')
    ).toEqual([])
    expect(passive.incomplete).toBe(true)
  })

  it('gives tsconfig.json precedence over an adjacent jsconfig.json regardless of load order', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{ "files": [], "references": [{ "path": "./apps/admin" }] }`,
      '/repo/apps/admin/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@/*": ["./ts-src/*"] } }
      }`,
      '/repo/apps/admin/jsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@/*": ["./js-src/*"] } }
      }`
    }
    const readFile = async (p: string) => (p in files ? { content: files[p] } : null)
    const pathsExist = async (paths: string[]) => paths.map((p) => p in files)
    const tsConfig = await loadWorktreeTsconfigPaths('/repo', readFile, 'local', {
      importerRelativePath: 'apps/admin/src/page.ts',
      pathsExist
    })
    expect(buildTsconfigAliasCandidates('@/u', tsConfig, 'apps/admin/src/page.ts')[0]).toBe(
      'apps/admin/ts-src/u.ts'
    )
    const jsConfig = await loadWorktreeTsconfigPaths('/repo', readFile, 'local', {
      importerRelativePath: 'apps/admin/src/legacy.js',
      pathsExist
    })
    expect(buildTsconfigAliasCandidates('@/u', jsConfig, 'apps/admin/src/legacy.js')[0]).toBe(
      'apps/admin/js-src/u.ts'
    )
  })

  it('marks truncated reference graphs incomplete while keeping exact-fit graphs cacheable', async () => {
    const makeRefs = (count: number) => {
      const files: Record<string, string> = {
        '/repo/tsconfig.json': JSON.stringify({
          files: [],
          references: Array.from({ length: count }, (_, i) => ({
            path: i === count - 1 ? `./pkgs/p${i}/tsconfig.app.json` : `./pkgs/p${i}`
          }))
        })
      }
      for (let i = 0; i < count; i += 1) {
        const key =
          i === count - 1 ? `/repo/pkgs/p${i}/tsconfig.app.json` : `/repo/pkgs/p${i}/tsconfig.json`
        files[key] = JSON.stringify({
          include: ['src'],
          compilerOptions: { paths: { '@/*': ['./src/*'] } }
        })
      }
      return files
    }

    const exactFiles = makeRefs(31)
    let exactReads = 0
    const exact = await loadWorktreeTsconfigPaths('/repo', async (p) => {
      exactReads += 1
      return p in exactFiles ? { content: exactFiles[p] } : null
    })
    expect(exact.incomplete).toBeFalsy()
    const readsAfterExact = exactReads
    await loadWorktreeTsconfigPaths('/repo', async (p) => {
      exactReads += 1
      return p in exactFiles ? { content: exactFiles[p] } : null
    })
    expect(exactReads).toBe(readsAfterExact)

    clearTsconfigPathsCache()
    const overflowFiles = makeRefs(32)
    const overflow = await loadWorktreeTsconfigPaths(
      '/repo',
      async (p) => (p in overflowFiles ? { content: overflowFiles[p] } : null),
      'local',
      { importerRelativePath: 'pkgs/p31/src/main.ts' }
    )
    expect(overflow.incomplete).toBe(true)
    expect(buildTsconfigAliasCandidates('@/x', overflow, 'pkgs/p31/src/main.ts')).toEqual([])

    clearTsconfigPathsCache()
    const deepFiles: Record<string, string> = {
      '/deep/tsconfig.json': `{ "files": [], "references": [{ "path": "./r1" }] }`,
      '/deep/r1/tsconfig.json': `{ "files": [], "references": [{ "path": "../r2" }] }`,
      '/deep/r2/tsconfig.json': `{ "files": [], "references": [{ "path": "../r3" }] }`,
      '/deep/r3/tsconfig.json': `{ "files": [], "references": [{ "path": "../r4" }] }`,
      '/deep/r4/tsconfig.json': `{ "include": ["src"] }`
    }
    const deep = await loadWorktreeTsconfigPaths('/deep', async (p) =>
      p in deepFiles ? { content: deepFiles[p] } : null
    )
    expect(deep.incomplete).toBe(true)
  })

  it('distinguishes confirmed ENOENT from transport failures and caches jsconfig.json cleanly', async () => {
    expect(isConfirmedMissingFileError({ code: 'ENOENT' })).toBe(true)
    expect(isConfirmedMissingFileError(new Error('ENOENT: no such file or directory'))).toBe(true)
    expect(isConfirmedMissingFileError(new Error('ENOTDIR: not a directory'))).toBe(true)
    expect(isConfirmedMissingFileError(new Error('Worktree not found'))).toBe(false)
    expect(isConfirmedMissingFileError(new Error('EACCES: permission denied'))).toBe(false)
    expect(isConfirmedMissingFileError(new Error('request timeout'))).toBe(false)

    let reads = 0
    const first = await loadWorktreeTsconfigPaths('/js-only', async (p) => {
      reads += 1
      return p === '/js-only/jsconfig.json'
        ? { content: `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }` }
        : null
    })
    expect(first.incomplete).toBeFalsy()
    expect(buildTsconfigAliasCandidates('@/x', first)[0]).toBe('src/x.ts')
    const afterFirst = reads
    await loadWorktreeTsconfigPaths('/js-only', async () => {
      reads += 1
      return null
    })
    expect(reads).toBe(afterFirst)
  })

  it('deduplicates repeated extends, bounds distinct extends, and still loads references', async () => {
    const dupFiles: Record<string, string> = {
      '/dup/tsconfig.json': JSON.stringify({
        extends: Array.from({ length: 1000 }, () => './base.json'),
        include: ['src']
      }),
      '/dup/base.json': `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`
    }
    let baseReads = 0
    const dup = await loadWorktreeTsconfigPaths('/dup', async (p) => {
      if (p === '/dup/base.json') {
        baseReads += 1
      }
      return p in dupFiles ? { content: dupFiles[p] } : null
    })
    expect(baseReads).toBe(1)
    expect(buildTsconfigAliasCandidates('@/x', dup, 'src/main.ts')[0]).toBe('src/x.ts')

    clearTsconfigPathsCache()
    const manyFiles: Record<string, string> = {
      '/many/tsconfig.json': JSON.stringify({
        extends: Array.from({ length: 10 }, (_, i) => `./b${i}.json`),
        references: [{ path: './apps/web' }]
      }),
      '/many/apps/web/tsconfig.json': `{ "include": ["src"], "compilerOptions": { "paths": { "@web/*": ["./src/*"] } } }`
    }
    let distinctBaseReads = 0
    for (let i = 0; i < 10; i += 1) {
      manyFiles[`/many/b${i}.json`] = `{}`
    }
    const many = await loadWorktreeTsconfigPaths('/many', async (p) => {
      if (/\/b\d+\.json$/.test(p)) {
        distinctBaseReads += 1
      }
      return p in manyFiles ? { content: manyFiles[p] } : null
    })
    expect(distinctBaseReads).toBe(8)
    expect(many.incomplete).toBe(true)
    expect(buildTsconfigAliasCandidates('@web/x', many, 'apps/web/src/main.ts')[0]).toBe(
      'apps/web/src/x.ts'
    )
  })

  it('marks extends depth cutoffs incomplete without default ownership while caching exact-fit chains', async () => {
    const chainFiles = (depthCount: number): Record<string, string> => {
      const files: Record<string, string> = {
        '/chain/tsconfig.json': `{
          "include": ["apps/**/*"],
          "compilerOptions": { "paths": { "@/*": ["./root-src/*"] } },
          "references": [{ "path": "./apps/ref" }]
        }`,
        '/chain/apps/ref/tsconfig.json': `{
          "extends": "./b1.json",
          "compilerOptions": { "paths": { "@/*": ["./ref-src/*"] } }
        }`
      }
      for (let i = 1; i <= depthCount; i += 1) {
        files[`/chain/apps/ref/b${i}.json`] =
          i < depthCount ? `{ "extends": "./b${i + 1}.json" }` : `{ "files": ["only.ts"] }`
      }
      return files
    }

    const exactFiles = chainFiles(4)
    let exactReads = 0
    const exact = await loadWorktreeTsconfigPaths('/chain', async (p) => {
      exactReads += 1
      return p in exactFiles ? { content: exactFiles[p] } : null
    })
    expect(exact.incomplete).toBeFalsy()
    const readsAfterExact = exactReads
    await loadWorktreeTsconfigPaths('/chain', async (p) => {
      exactReads += 1
      return p in exactFiles ? { content: exactFiles[p] } : null
    })
    expect(exactReads).toBe(readsAfterExact)

    clearTsconfigPathsCache()
    const cutoffFiles = chainFiles(5)
    let cutoffReads = 0
    const cutoff = await loadWorktreeTsconfigPaths('/chain', async (p) => {
      cutoffReads += 1
      return p in cutoffFiles ? { content: cutoffFiles[p] } : null
    })
    expect(cutoff.incomplete).toBe(true)
    expect(buildTsconfigAliasCandidates('@/x', cutoff, 'apps/ref/other.ts')[0]).toBe(
      'root-src/x.ts'
    )
    const readsAfterCutoff = cutoffReads
    await loadWorktreeTsconfigPaths('/chain', async (p) => {
      cutoffReads += 1
      return p in cutoffFiles ? { content: cutoffFiles[p] } : null
    })
    expect(cutoffReads).toBeGreaterThan(readsAfterCutoff)
  })

  it('keeps missing required extends and reference dependencies non-cacheable until present', async () => {
    const extFiles: Record<string, string> = {
      '/ext-miss/tsconfig.json': `{ "extends": "./generated.json", "include": ["src"] }`
    }
    const firstExt = await loadWorktreeTsconfigPaths('/ext-miss', async (p) =>
      p in extFiles ? { content: extFiles[p] } : null
    )
    expect(firstExt.incomplete).toBe(true)

    extFiles['/ext-miss/generated.json'] =
      `{ "compilerOptions": { "paths": { "@gen/*": ["./gen/*"] } } }`
    let secondExtReads = 0
    const secondExt = await loadWorktreeTsconfigPaths('/ext-miss', async (p) => {
      secondExtReads += 1
      return p in extFiles ? { content: extFiles[p] } : null
    })
    expect(secondExt.incomplete).toBeFalsy()
    expect(buildTsconfigAliasCandidates('@gen/x', secondExt, 'src/a.ts')[0]).toBe('gen/x.ts')
    const afterSecondExt = secondExtReads
    await loadWorktreeTsconfigPaths('/ext-miss', async () => {
      secondExtReads += 1
      return null
    })
    expect(secondExtReads).toBe(afterSecondExt)

    clearTsconfigPathsCache()
    const refFiles: Record<string, string> = {
      '/ref-miss/tsconfig.json': `{ "files": [], "references": [{ "path": "./apps/gen" }] }`
    }
    const firstRef = await loadWorktreeTsconfigPaths('/ref-miss', async (p) =>
      p in refFiles ? { content: refFiles[p] } : null
    )
    expect(firstRef.incomplete).toBe(true)

    refFiles['/ref-miss/apps/gen/tsconfig.json'] =
      `{ "include": ["src"], "compilerOptions": { "paths": { "@g/*": ["./src/*"] } } }`
    const secondRef = await loadWorktreeTsconfigPaths('/ref-miss', async (p) =>
      p in refFiles ? { content: refFiles[p] } : null
    )
    expect(secondRef.incomplete).toBeFalsy()
    expect(buildTsconfigAliasCandidates('@g/x', secondRef, 'apps/gen/src/a.ts')[0]).toBe(
      'apps/gen/src/x.ts'
    )
  })

  it('marks capped ancestor discovery incomplete, blocks merged fallback, and reuses negative probe', async () => {
    const files: Record<string, string> = {
      '/deep-anc/tsconfig.json': `{ "files": [], "references": [{ "path": "./apps/sibling" }] }`,
      '/deep-anc/apps/sibling/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@/*": ["./sib-src/*"] } }
      }`
    }
    const deepRel = `${Array.from({ length: 18 }, (_, i) => `d${i}`).join('/')}/file.ts`
    const readFile = async (p: string) => (p in files ? { content: files[p] } : null)
    const probePathsExist = vi.fn(async (paths: string[]) => paths.map((p) => p in files))

    const first = await loadWorktreeTsconfigPaths('/deep-anc', readFile, 'local', {
      importerRelativePath: deepRel,
      probePathsExist
    })
    expect(first.incomplete).toBe(true)
    expect(buildTsconfigAliasCandidates('@/x', first, deepRel)).toEqual([])
    expect(probePathsExist).toHaveBeenCalledTimes(1)

    const second = await loadWorktreeTsconfigPaths('/deep-anc', readFile, 'local', {
      importerRelativePath: deepRel,
      probePathsExist
    })
    expect(second.incomplete).toBe(true)
    expect(buildTsconfigAliasCandidates('@/x', second, deepRel)).toEqual([])
    expect(probePathsExist).toHaveBeenCalledTimes(1)
  })

  it('matches filesystem error identifiers instead of path tokens in isConfirmedMissingFileError', () => {
    expect(isConfirmedMissingFileError({ code: 'EACCES', message: 'ENOENT: fake' })).toBe(false)
    expect(
      isConfirmedMissingFileError(new Error('RPC timeout reading /tmp/ENOENT/tsconfig.json'))
    ).toBe(false)
    expect(isConfirmedMissingFileError(new Error('Failed to stat /repo/EISDIR/index.ts'))).toBe(
      false
    )
    expect(
      isConfirmedMissingFileError(
        new Error("Error invoking remote method 'fs:read': Error: ENOENT: no such file")
      )
    ).toBe(true)
    expect(
      isConfirmedMissingFileError(
        new Error("Error invoking remote method 'fs:read': Error: ENOTDIR: not a directory")
      )
    ).toBe(true)
    expect(
      isConfirmedMissingFileError(
        new Error("Error invoking remote method 'fs:read': Not a regular file")
      )
    ).toBe(true)
  })

  it('prefers a complete root project record over a partial ancestor copy for the same configPath', async () => {
    const files: Record<string, string> = {
      '/merge/tsconfig.json': `{
        "files": [],
        "references": [{ "path": "./packages/shared" }]
      }`,
      '/merge/packages/shared/tsconfig.json': `{
        "extends": "./files-base.json",
        "compilerOptions": { "paths": { "@/*": ["./shared-src/*"] } }
      }`,
      '/merge/packages/shared/files-base.json': `{ "files": ["only.ts"] }`,
      '/merge/apps/web/tsconfig.json': `{
        "include": ["../../packages/shared/**/*"],
        "compilerOptions": { "paths": { "@/*": ["./web-src/*"] } },
        "references": [
          ${Array.from({ length: 14 }, (_, i) => `{ "path": "./pad${i}" }`).join(', ')},
          { "path": "../../packages/shared" }
        ]
      }`
    }
    for (let i = 0; i < 14; i += 1) {
      files[`/merge/apps/web/pad${i}/tsconfig.json`] = `{ "files": [] }`
    }
    const readFile = async (p: string) => (p in files ? { content: files[p] } : null)
    const probePathsExist = async (paths: string[]) => paths.map((p) => p in files)

    const merged = await loadWorktreeTsconfigPaths('/merge', readFile, 'local', {
      importerRelativePath: 'packages/shared/only.ts',
      probePathsExist,
      passive: false
    })
    // Trigger passive budget exhaustion on ancestor load: only 16 reads -> shared loads without its parent.
    clearTsconfigPathsCache()
    await loadWorktreeTsconfigPaths('/merge', readFile, 'local')
    const withPartialAncestor = await loadWorktreeTsconfigPaths('/merge', readFile, 'local', {
      importerRelativePath: 'apps/web/entry.ts',
      probePathsExist,
      passive: true
    })
    expect(
      buildTsconfigAliasCandidates('@/x', withPartialAncestor, 'packages/shared/only.ts')[0]
    ).toBe('packages/shared/shared-src/x.ts')
    expect(buildTsconfigAliasCandidates('@/x', merged, 'packages/shared/only.ts')[0]).toBe(
      'packages/shared/shared-src/x.ts'
    )
  })

  it('deduplicates normalized references before exhausting the read budget', async () => {
    const files: Record<string, string> = {
      '/dedup/tsconfig.json': JSON.stringify({
        files: [],
        references: [
          { path: './apps/a' },
          { path: './apps/a/' },
          { path: './apps/a/tsconfig.json' },
          { path: './apps/a/../a' },
          { path: './apps/b' }
        ]
      }),
      '/dedup/apps/a/tsconfig.json': JSON.stringify({
        extends: Array.from({ length: 8 }, (_, i) => `./b${i}.json`),
        include: ['src']
      }),
      '/dedup/apps/b/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@b/*": ["./src/*"] } }
      }`
    }
    for (let i = 0; i < 8; i += 1) {
      files[`/dedup/apps/a/b${i}.json`] = `{ "extends": "./leaf${i}.json" }`
      files[`/dedup/apps/a/leaf${i}.json`] = `{}`
    }
    let aReads = 0
    const config = await loadWorktreeTsconfigPaths('/dedup', async (p) => {
      if (p === '/dedup/apps/a/tsconfig.json') {
        aReads += 1
      }
      return p in files ? { content: files[p] } : null
    })
    expect(aReads).toBe(1)
    expect(config.incomplete).toBeFalsy()
    expect(buildTsconfigAliasCandidates('@b/x', config, 'apps/b/src/main.ts')[0]).toBe(
      'apps/b/src/x.ts'
    )
  })

  it('marks package-based extends incomplete without synthesizing default directory ownership', async () => {
    const files: Record<string, string> = {
      '/pkg-ext/tsconfig.json': `{
        "include": ["apps/**/*"],
        "compilerOptions": { "paths": { "@/*": ["./root-src/*"] } },
        "references": [{ "path": "./apps/admin" }]
      }`,
      '/pkg-ext/apps/admin/tsconfig.json': `{
        "extends": "@company/tsconfig/base.json",
        "compilerOptions": { "paths": { "@/*": ["./admin-src/*"] } }
      }`
    }
    let reads = 0
    const config = await loadWorktreeTsconfigPaths('/pkg-ext', async (p) => {
      reads += 1
      return p in files ? { content: files[p] } : null
    })
    expect(config.incomplete).toBe(true)
    expect(buildTsconfigAliasCandidates('@/x', config, 'apps/admin/src/page.ts')[0]).toBe(
      'root-src/x.ts'
    )
    const afterFirst = reads
    await loadWorktreeTsconfigPaths('/pkg-ext', async (p) => {
      reads += 1
      return p in files ? { content: files[p] } : null
    })
    expect(reads).toBeGreaterThan(afterFirst)
  })

  it('never falls back to merged worktree rules for a sibling-only alias even when complete', async () => {
    const files: Record<string, string> = {
      '/no-fallback/tsconfig.json': `{
        "files": [],
        "references": [{ "path": "./apps/web" }, { "path": "./apps/admin" }]
      }`,
      '/no-fallback/apps/web/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@shared/*": ["./shared/*"] } }
      }`,
      '/no-fallback/apps/admin/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`
    }
    const config = await loadWorktreeTsconfigPaths('/no-fallback', async (p) =>
      p in files ? { content: files[p] } : null
    )
    expect(config.incomplete).toBeFalsy()
    expect(buildTsconfigAliasCandidates('@shared/x', config, 'apps/web/src/page.ts')[0]).toBe(
      'apps/web/shared/x.ts'
    )
    expect(buildTsconfigAliasCandidates('@shared/x', config, 'apps/admin/src/page.ts')).toEqual([])
    expect(buildTsconfigAliasCandidates('@shared/x', config, 'tools/script.ts')).toEqual([])
  })

  it('preserves directory intent for dot include and exclude patterns in dotted directories', async () => {
    const files: Record<string, string> = {
      '/dotted/tsconfig.json': `{
        "files": [],
        "references": [
          { "path": "./apps/example.com" },
          { "path": "./apps/excluded.com" },
          { "path": "./apps/exact-file" }
        ]
      }`,
      '/dotted/apps/example.com/tsconfig.json': `{
        "include": ["."],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`,
      '/dotted/apps/excluded.com/tsconfig.json': `{
        "include": ["**/*"],
        "exclude": ["."],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`,
      '/dotted/apps/exact-file/tsconfig.json': `{
        "include": ["src/index.ts"],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`
    }
    const config = await loadWorktreeTsconfigPaths('/dotted', async (p) =>
      p in files ? { content: files[p] } : null
    )
    const projects = config.projects ?? []

    expect(
      selectOwningProjectsForFile(projects, 'apps/example.com/index.ts').map((p) => p.configPath)
    ).toEqual(['apps/example.com/tsconfig.json'])
    expect(
      selectOwningProjectsForFile(projects, 'apps/example.com/src/main.ts').map((p) => p.configPath)
    ).toEqual(['apps/example.com/tsconfig.json'])
    expect(selectOwningProjectsForFile(projects, 'apps/example.com.bak/src/main.ts')).toEqual([])
    expect(buildTsconfigAliasCandidates('@/util', config, 'apps/example.com/src/main.ts')[0]).toBe(
      'apps/example.com/src/util.ts'
    )

    // "exclude": ["."] in a dotted directory excludes files inside that directory.
    expect(selectOwningProjectsForFile(projects, 'apps/excluded.com/index.ts')).toEqual([])
    expect(selectOwningProjectsForFile(projects, 'apps/excluded.com/src/main.ts')).toEqual([])

    // Explicit file patterns with extensions remain exact file matches, not directory shorthands.
    expect(
      selectOwningProjectsForFile(projects, 'apps/exact-file/src/index.ts').map((p) => p.configPath)
    ).toEqual(['apps/exact-file/tsconfig.json'])
    expect(selectOwningProjectsForFile(projects, 'apps/exact-file/src/other.ts')).toEqual([])
    expect(selectOwningProjectsForFile(projects, 'apps/exact-file/src/index.ts/child.ts')).toEqual(
      []
    )
  })

  it('resolves aliases for imported files outside files/include without sharing across siblings', async () => {
    const singleFiles: Record<string, string> = {
      '/single/tsconfig.json': `{
        "files": ["src/main.ts"],
        "compilerOptions": { "outDir": "dist", "paths": { "@/*": ["./src/*"] } }
      }`
    }
    const single = await loadWorktreeTsconfigPaths('/single', async (p) =>
      p in singleFiles ? { content: singleFiles[p] } : null
    )
    expect(buildTsconfigAliasCandidates('@/util', single, 'src/feature.ts')[0]).toBe('src/util.ts')
    expect(buildTsconfigAliasCandidates('@/util', single, 'tools/script.ts')).toEqual([])
    expect(buildTsconfigAliasCandidates('@/util', single, 'node_modules/pkg/index.ts')).toEqual([])
    expect(buildTsconfigAliasCandidates('@/util', single, 'dist/feature.ts')).toEqual([])

    clearTsconfigPathsCache()
    const viteFiles: Record<string, string> = {
      '/vite/tsconfig.json': `{
        "files": [],
        "references": [{ "path": "./tsconfig.app.json" }, { "path": "./tsconfig.node.json" }]
      }`,
      '/vite/tsconfig.app.json': `{
        "files": ["src/main.ts"],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`,
      '/vite/tsconfig.node.json': `{ "include": ["vite.config.ts"] }`
    }
    const vite = await loadWorktreeTsconfigPaths('/vite', async (p) =>
      p in viteFiles ? { content: viteFiles[p] } : null
    )
    expect(buildTsconfigAliasCandidates('@/util', vite, 'src/feature.ts')[0]).toBe('src/util.ts')
    expect(buildTsconfigAliasCandidates('@/util', vite, 'vite.config.ts')).toEqual([])
    expect(buildTsconfigAliasCandidates('@/util', vite, 'scripts/build.ts')).toEqual([])

    clearTsconfigPathsCache()
    const monoFiles: Record<string, string> = {
      '/mono/tsconfig.json': `{
        "files": [],
        "references": [{ "path": "./apps/web" }, { "path": "./apps/admin" }]
      }`,
      '/mono/apps/web/tsconfig.json': `{
        "files": ["src/main.ts"],
        "compilerOptions": { "paths": { "@web/*": ["./src/*"] } }
      }`,
      '/mono/apps/admin/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@admin/*": ["./src/*"] } }
      }`
    }
    const mono = await loadWorktreeTsconfigPaths('/mono', async (p) =>
      p in monoFiles ? { content: monoFiles[p] } : null
    )
    expect(buildTsconfigAliasCandidates('@web/x', mono, 'apps/web/src/feature.ts')[0]).toBe(
      'apps/web/src/x.ts'
    )
    expect(buildTsconfigAliasCandidates('@admin/x', mono, 'apps/web/src/feature.ts')).toEqual([])
    expect(buildTsconfigAliasCandidates('@web/x', mono, 'apps/admin/src/page.ts')).toEqual([])

    clearTsconfigPathsCache()
    const ambigFiles: Record<string, string> = {
      '/ambig/tsconfig.json': `{
        "files": [],
        "references": [{ "path": "./tsconfig.a.json" }, { "path": "./tsconfig.b.json" }]
      }`,
      '/ambig/tsconfig.a.json': `{
        "files": ["src/a.ts"],
        "compilerOptions": { "paths": { "@/*": ["./a/*"] } }
      }`,
      '/ambig/tsconfig.b.json': `{
        "files": ["src/b.ts"],
        "compilerOptions": { "paths": { "@/*": ["./b/*"] } }
      }`
    }
    const ambig = await loadWorktreeTsconfigPaths('/ambig', async (p) =>
      p in ambigFiles ? { content: ambigFiles[p] } : null
    )
    expect(buildTsconfigAliasCandidates('@/x', ambig, 'src/shared.ts')).toEqual([])

    clearTsconfigPathsCache()
    const competingFiles: Record<string, string> = {
      '/competing/tsconfig.json': `{
        "files": [],
        "references": [{ "path": "./tsconfig.a.json" }, { "path": "./tsconfig.b.json" }]
      }`,
      '/competing/tsconfig.a.json': `{
        "files": ["src/a.ts"],
        "compilerOptions": { "baseUrl": "./a" }
      }`,
      '/competing/tsconfig.b.json': `{
        "files": ["src/b.ts"]
      }`
    }
    const competing = await loadWorktreeTsconfigPaths('/competing', async (p) =>
      p in competingFiles ? { content: competingFiles[p] } : null
    )
    expect(buildTsconfigAliasCandidates('pkg', competing, 'src/helper.ts')).toEqual([])

    clearTsconfigPathsCache()
    const allowJsFiles: Record<string, string> = {
      '/allowjs/tsconfig.json': `{ "files": [], "references": [{ "path": "./tsconfig.a.json" }, { "path": "./tsconfig.b.json" }] }`,
      '/allowjs/tsconfig.a.json': `{ "files": ["src/main.ts"], "compilerOptions": { "allowJs": true, "paths": { "@/*": ["./src/*"] } } }`,
      '/allowjs/tsconfig.b.json': `{ "files": ["src/tool.ts"] }`
    }
    const allowJs = await loadWorktreeTsconfigPaths('/allowjs', async (p) =>
      p in allowJsFiles ? { content: allowJsFiles[p] } : null
    )
    expect(buildTsconfigAliasCandidates('@/x', allowJs, 'src/helper.js')[0]).toBe('src/x.ts')
    expect(buildTsconfigAliasCandidates('@/x', allowJs, 'src/helper.ts')).toEqual([])
  })

  it('folds ownership case for Windows roots while preserving POSIX and WSL case sensitivity', async () => {
    const configJson = `{
      "files": ["App/Main.ts"],
      "include": ["Src"],
      "exclude": ["Src/Gen"],
      "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
    }`
    const winConfig = await loadWorktreeTsconfigPaths('C:\\repo', async (p) =>
      p === 'C:\\repo\\tsconfig.json' ? { content: configJson } : null
    )
    expect(winConfig.ignoreCase).toBe(true)
    expect(
      selectOwningProjectsForFile(winConfig.projects ?? [], 'src/main.ts', { ignoreCase: true })
    ).toHaveLength(1)
    expect(
      selectOwningProjectsForFile(winConfig.projects ?? [], 'app/main.ts', { ignoreCase: true })
    ).toHaveLength(1)
    expect(
      selectOwningProjectsForFile(winConfig.projects ?? [], 'src/gen/a.ts', { ignoreCase: true })
    ).toEqual([])
    expect(buildTsconfigAliasCandidates('@/util', winConfig, 'src/main.ts')[0]).toBe('src/util.ts')
    expect(buildTsconfigAliasCandidates('@/util', winConfig, 'app/feature.ts')[0]).toBe(
      'src/util.ts'
    )

    clearTsconfigPathsCache()
    const winAncFiles = new Map<string, string>([
      ['c:\\repo\\tsconfig.json', `{ "files": [] }`],
      [
        'c:\\repo\\apps\\admin\\tsconfig.json',
        `{ "include": ["Src"], "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`
      ]
    ])
    const winAnc = await loadWorktreeTsconfigPaths(
      'C:\\repo',
      async (p) => {
        const content = winAncFiles.get(p.toLowerCase())
        return content ? { content } : null
      },
      'local',
      {
        importerRelativePath: 'apps/admin/src/page.ts',
        pathsExist: async (paths) => paths.map((p) => winAncFiles.has(p.toLowerCase()))
      }
    )
    expect(buildTsconfigAliasCandidates('@/util', winAnc, 'apps/admin/src/page.ts')[0]).toBe(
      'apps/admin/src/util.ts'
    )

    clearTsconfigPathsCache()
    const uncConfig = await loadWorktreeTsconfigPaths('\\\\server\\share\\repo', async (p) =>
      p === '\\\\server\\share\\repo\\tsconfig.json' ? { content: configJson } : null
    )
    expect(buildTsconfigAliasCandidates('@/util', uncConfig, 'src/main.ts')[0]).toBe('src/util.ts')

    clearTsconfigPathsCache()
    const posixConfig = await loadWorktreeTsconfigPaths('/repo', async (p) =>
      p === '/repo/tsconfig.json' ? { content: configJson } : null
    )
    expect(posixConfig.ignoreCase).toBeUndefined()
    expect(selectOwningProjectsForFile(posixConfig.projects ?? [], 'src/main.ts')).toEqual([])
    expect(selectOwningProjectsForFile(posixConfig.projects ?? [], 'app/main.ts')).toEqual([])
    expect(selectOwningProjectsForFile(posixConfig.projects ?? [], 'Src/gen/a.ts')).toHaveLength(1)
    expect(selectOwningProjectsForFile(posixConfig.projects ?? [], 'Src/Gen/a.ts')).toEqual([])
    expect(buildTsconfigAliasCandidates('@/util', posixConfig, 'src/main.ts')).toEqual([])
    expect(buildTsconfigAliasCandidates('@/util', posixConfig, 'app/feature.ts')).toEqual([])

    clearTsconfigPathsCache()
    const wslRoot = '\\\\wsl.localhost\\Ubuntu\\home\\user\\repo'
    const wslConfig = await loadWorktreeTsconfigPaths(wslRoot, async (p) =>
      p === `${wslRoot}\\tsconfig.json` ? { content: configJson } : null
    )
    expect(wslConfig.ignoreCase).toBeUndefined()
    expect(buildTsconfigAliasCandidates('@/util', wslConfig, 'src/main.ts')).toEqual([])
  })
})
