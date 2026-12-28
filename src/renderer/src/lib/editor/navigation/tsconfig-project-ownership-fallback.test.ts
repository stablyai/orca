import { beforeEach, describe, expect, it } from 'vitest'
import {
  buildTsconfigAliasCandidates,
  clearTsconfigPathsCache,
  loadWorktreeTsconfigPaths
} from './tsconfig-paths-resolver'

describe('tsconfig package-based extends fallback', () => {
  beforeEach(() => {
    clearTsconfigPathsCache()
  })

  it('preserves local alias mappings when package-based extends cannot be loaded and no other project owns the file', async () => {
    const files: Record<string, string> = {
      '/app/tsconfig.json': `{
        "extends": "@repo/tsconfig/app.json",
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`
    }
    const config = await loadWorktreeTsconfigPaths('/app', async (p) =>
      p in files ? { content: files[p] } : null
    )
    expect(config.incomplete).toBe(true)
    expect(config.incompleteFromUnhandledExtendsOnly).toBe(true)
    expect(buildTsconfigAliasCandidates('@/util', config, 'src/page.ts')[0]).toBe('src/util.ts')
  })

  it('keeps sibling isolation and explicit ownership when an app uses package-based extends', async () => {
    const files: Record<string, string> = {
      '/mono/tsconfig.json': `{
        "files": [],
        "references": [{ "path": "./apps/web" }, { "path": "./apps/admin" }]
      }`,
      '/mono/apps/web/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@web/*": ["./src/*"] } }
      }`,
      '/mono/apps/admin/tsconfig.json': `{
        "extends": "@repo/tsconfig/app.json",
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`
    }
    const config = await loadWorktreeTsconfigPaths('/mono', async (p) =>
      p in files ? { content: files[p] } : null
    )
    expect(config.incomplete).toBe(true)
    expect(buildTsconfigAliasCandidates('@/x', config, 'apps/admin/src/page.ts')[0]).toBe(
      'apps/admin/src/x.ts'
    )
    expect(buildTsconfigAliasCandidates('@web/x', config, 'apps/admin/src/page.ts')).toEqual([])
    expect(buildTsconfigAliasCandidates('@/x', config, 'apps/web/src/page.ts')).toEqual([])
    expect(buildTsconfigAliasCandidates('@/x', config, 'tools/script.ts')).toEqual([])

    // Explicit ownership in another project still wins over the incomplete package-extends app.
    clearTsconfigPathsCache()
    const explicitOwnerFiles: Record<string, string> = {
      '/explicit/tsconfig.json': `{
        "include": ["apps/**/*"],
        "compilerOptions": { "paths": { "@/*": ["./root-src/*"] } },
        "references": [{ "path": "./apps/admin" }]
      }`,
      '/explicit/apps/admin/tsconfig.json': `{
        "extends": "@repo/tsconfig/app.json",
        "compilerOptions": { "paths": { "@/*": ["./admin-src/*"] } }
      }`
    }
    const explicit = await loadWorktreeTsconfigPaths('/explicit', async (p) =>
      p in explicitOwnerFiles ? { content: explicitOwnerFiles[p] } : null
    )
    expect(buildTsconfigAliasCandidates('@/x', explicit, 'apps/admin/src/page.ts')[0]).toBe(
      'root-src/x.ts'
    )
  })

  it('still blocks fallback when package-based extends is combined with missing references', async () => {
    const files: Record<string, string> = {
      '/broken/tsconfig.json': `{
        "extends": "@repo/tsconfig/app.json",
        "references": [{ "path": "./missing" }],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`
    }
    const config = await loadWorktreeTsconfigPaths('/broken', async (p) =>
      p in files ? { content: files[p] } : null
    )
    expect(config.incomplete).toBe(true)
    expect(config.incompleteFromUnhandledExtendsOnly).toBeUndefined()
    expect(buildTsconfigAliasCandidates('@/x', config, 'src/page.ts')).toEqual([])
  })

  it('clears the unhandled-extends-only flag when nearer ancestor discovery fails', async () => {
    const files: Record<string, string> = {
      '/root/tsconfig.json': `{
        "extends": "@repo/tsconfig/base.json",
        "compilerOptions": { "paths": { "@/*": ["./root-src/*"] } }
      }`
    }
    const config = await loadWorktreeTsconfigPaths(
      '/root',
      async (p) => (p in files ? { content: files[p] } : null),
      'local',
      {
        importerRelativePath: 'apps/admin/src/page.ts',
        probePathsExist: async () => [null, null]
      }
    )
    expect(config.incomplete).toBe(true)
    expect(config.incompleteFromUnhandledExtendsOnly).toBeUndefined()
    expect(buildTsconfigAliasCandidates('@/x', config, 'apps/admin/src/page.ts')).toEqual([])
  })
})
