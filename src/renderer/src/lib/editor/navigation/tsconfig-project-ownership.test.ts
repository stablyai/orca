import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearDefinitionResolutionCache,
  resolveSymbolDefinitions,
  type DefinitionSearchHost
} from './symbol-definition-resolver'
import { resolveRelativeConfigPath } from './tsconfig-config-dir'
import {
  buildTsconfigAliasCandidates,
  clearTsconfigPathsCache,
  loadWorktreeTsconfigPaths
} from './tsconfig-paths-resolver'
import { selectOwningProjectsForFile } from './tsconfig-project-ownership'

function createHost(files: Record<string, string>): {
  host: DefinitionSearchHost
  pathsExist: ReturnType<typeof vi.fn<(paths: string[]) => Promise<boolean[]>>>
  searchFiles: ReturnType<
    typeof vi.fn<() => Promise<{ files: never[]; totalMatches: number; truncated: boolean }>>
  >
} {
  const pathsExist = vi.fn(async (paths: string[]) => paths.map((p) => p in files))
  const searchFiles = vi.fn(async () => ({ files: [], totalMatches: 0, truncated: false }))
  return {
    host: {
      searchFiles,
      readFile: async (p) => (p in files ? { content: files[p] } : null),
      pathsExist
    },
    pathsExist,
    searchFiles
  }
}

describe('tsconfig project ownership', () => {
  beforeEach(() => {
    clearTsconfigPathsCache()
    clearDefinitionResolutionCache()
  })

  it('scopes @/* imports in referenced monorepo apps to the importing project', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{
        "files": [],
        "references": [{ "path": "./apps/web" }, { "path": "./apps/admin" }]
      }`,
      '/repo/apps/web/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`,
      '/repo/apps/admin/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`,
      '/repo/apps/web/src/config.ts': `export const webConfig = 'web'\n`,
      '/repo/apps/admin/src/config.ts': `export const adminConfig = 'admin'\n`,
      '/repo/apps/web/src/web-only.ts': `export const webOnly = true\n`
    }
    const { host, searchFiles } = createHost(files)

    const adminLine = `import { adminConfig } from '@/config'`
    const adminResult = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/apps/admin/src/main.ts',
        relativePath: 'apps/admin/src/main.ts',
        languageId: 'typescript',
        sourceText: `${adminLine}\n`,
        lineText: adminLine,
        lineNumber: 1,
        column: adminLine.indexOf('config') + 1,
        symbolName: 'config'
      },
      host
    )
    expect(adminResult).toHaveLength(1)
    expect(adminResult[0]?.relativePath).toBe('apps/admin/src/config.ts')
    expect(searchFiles).not.toHaveBeenCalled()

    const webOnlyLine = `import { webOnly } from '@/web-only'`
    const webOnlyFromAdmin = await resolveSymbolDefinitions(
      {
        worktreePath: '/repo',
        filePath: '/repo/apps/admin/src/main.ts',
        relativePath: 'apps/admin/src/main.ts',
        languageId: 'typescript',
        sourceText: `${webOnlyLine}\n`,
        lineText: webOnlyLine,
        lineNumber: 1,
        column: webOnlyLine.indexOf('web-only') + 1,
        symbolName: 'web-only'
      },
      host
    )
    expect(webOnlyFromAdmin).toEqual([])
  })

  it('supports multi-target fallback and owning project baseUrl without blocking non-overlapping root aliases', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{
        "compilerOptions": {
          "baseUrl": ".",
          "paths": { "@shared/*": ["./shared/*"] }
        },
        "references": [{ "path": "./apps/web" }, { "path": "./apps/admin" }]
      }`,
      '/repo/apps/web/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@/*": ["./missing/*", "./src/*"] } }
      }`,
      '/repo/apps/admin/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": {
          "baseUrl": ".",
          "paths": { "@/*": ["./missing/*", "./src/*"] }
        }
      }`
    }
    const config = await loadWorktreeTsconfigPaths('/repo', async (p) =>
      p in files ? { content: files[p] } : null
    )

    const webCandidates = buildTsconfigAliasCandidates('@/button', config, 'apps/web/src/app.ts')
    expect(webCandidates).toContain('apps/web/missing/button.ts')
    expect(webCandidates).toContain('apps/web/src/button.ts')
    expect(webCandidates).not.toContain('apps/admin/src/button.ts')

    // Owning project baseUrl: "." must beat root baseUrl for bare specifiers...
    expect(buildTsconfigAliasCandidates('features/home', config, 'apps/admin/src/app.ts')[0]).toBe(
      'apps/admin/features/home.ts'
    )
    // ...and uses admin's own baseUrl without leaking root's @shared/* paths mapping.
    const adminShared = buildTsconfigAliasCandidates('@shared/env', config, 'apps/admin/src/app.ts')
    expect(adminShared[0]).toBe('apps/admin/@shared/env.ts')
    expect(adminShared).not.toContain('shared/env.ts')
  })

  it('follows nested Vite solution-style references (files: [] -> tsconfig.app.json)', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{ "files": [], "references": [{ "path": "./apps/web" }] }`,
      '/repo/apps/web/tsconfig.json': `{
        "files": [],
        "references": [{ "path": "./tsconfig.app.json" }]
      }`,
      '/repo/apps/web/tsconfig.app.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`
    }
    const config = await loadWorktreeTsconfigPaths('/repo', async (p) =>
      p in files ? { content: files[p] } : null
    )
    expect(buildTsconfigAliasCandidates('@/view', config, 'apps/web/src/main.ts')[0]).toBe(
      'apps/web/src/view.ts'
    )
  })

  it('inherits paths (${configDir}), include, allowJs, checkJs, and outDir through array extends', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{
        "files": [],
        "references": [{ "path": "./apps/app" }]
      }`,
      '/repo/config/tsconfig.first.json': `{
        "include": ["\${configDir}/src"],
        "compilerOptions": {
          "allowJs": false,
          "outDir": "\${configDir}/dist",
          "paths": { "@/*": ["\${configDir}/wrong/*"] }
        }
      }`,
      '/repo/config/tsconfig.second.json': `{
        "compilerOptions": {
          "checkJs": true,
          "paths": { "@/*": ["\${configDir}/src/*"] }
        }
      }`,
      '/repo/apps/app/tsconfig.json': `{
        "extends": ["../../config/tsconfig.first.json", "../../config/tsconfig.second.json"]
      }`
    }
    const config = await loadWorktreeTsconfigPaths('/repo', async (p) =>
      p in files ? { content: files[p] } : null
    )

    // Later entry in extends array wins for paths (@/* -> src/*, not wrong/*).
    expect(buildTsconfigAliasCandidates('@/entry', config, 'apps/app/src/main.ts')[0]).toBe(
      'apps/app/src/entry.ts'
    )
    // allowJs: false from first base overrides checkJs: true for JS files.
    expect(selectOwningProjectsForFile(config.projects ?? [], 'apps/app/src/legacy.js')).toEqual([])
    // Inherited outDir is implicitly excluded.
    expect(selectOwningProjectsForFile(config.projects ?? [], 'apps/app/dist/main.ts')).toEqual([])
  })

  it('applies implicit node_modules/outDir exclusions while keeping explicit files entries', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{
        "files": ["excluded-dir/explicit.ts"],
        "include": ["src", "excluded-dir"],
        "exclude": ["excluded-dir"],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`
    }
    const config = await loadWorktreeTsconfigPaths('/repo', async (p) =>
      p in files ? { content: files[p] } : null
    )
    const projects = config.projects ?? []

    expect(selectOwningProjectsForFile(projects, 'node_modules/pkg/index.ts')).toEqual([])
    expect(selectOwningProjectsForFile(projects, 'excluded-dir/ignored.ts')).toEqual([])
    // Explicit `files` entries are never dropped by `exclude`.
    expect(
      selectOwningProjectsForFile(projects, 'excluded-dir/explicit.ts').map((p) => p.configPath)
    ).toEqual(['tsconfig.json'])
  })

  it('honors allowJs, checkJs, and jsconfig.json for extensionless include patterns', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{
        "files": [],
        "references": [
          { "path": "./packages/ts-only" },
          { "path": "./packages/allow-js" },
          { "path": "./packages/check-js" },
          { "path": "./packages/js-proj/jsconfig.json" }
        ]
      }`,
      '/repo/packages/ts-only/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`,
      '/repo/packages/allow-js/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "allowJs": true, "paths": { "@/*": ["./src/*"] } }
      }`,
      '/repo/packages/check-js/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "checkJs": true, "paths": { "@/*": ["./src/*"] } }
      }`,
      '/repo/packages/js-proj/jsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`
    }
    const config = await loadWorktreeTsconfigPaths('/repo', async (p) =>
      p in files ? { content: files[p] } : null
    )
    const projects = config.projects ?? []

    expect(selectOwningProjectsForFile(projects, 'packages/ts-only/src/main.js')).toEqual([])
    expect(
      selectOwningProjectsForFile(projects, 'packages/allow-js/src/main.js').map(
        (p) => p.configPath
      )
    ).toEqual(['packages/allow-js/tsconfig.json'])
    expect(
      selectOwningProjectsForFile(projects, 'packages/check-js/src/main.js').map(
        (p) => p.configPath
      )
    ).toEqual(['packages/check-js/tsconfig.json'])
    expect(
      selectOwningProjectsForFile(projects, 'packages/js-proj/src/main.js').map((p) => p.configPath)
    ).toEqual(['packages/js-proj/jsconfig.json'])
    expect(buildTsconfigAliasCandidates('@/util', config, 'packages/allow-js/src/main.js')[0]).toBe(
      'packages/allow-js/src/util.ts'
    )
    expect(buildTsconfigAliasCandidates('@/util', config, 'packages/check-js/src/main.js')[0]).toBe(
      'packages/check-js/src/util.ts'
    )
    expect(buildTsconfigAliasCandidates('@/util', config, 'packages/js-proj/src/main.js')[0]).toBe(
      'packages/js-proj/src/util.ts'
    )
  })

  it('discovers unreferenced ancestor tsconfig.json and caches negative probes via batched pathsExist', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{ "files": [] }`,
      '/repo/packages/unreferenced/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`
    }
    const { host, pathsExist } = createHost(files)

    const hit = await loadWorktreeTsconfigPaths('/repo', host.readFile, 'local', {
      importerRelativePath: 'packages/unreferenced/src/index.ts',
      pathsExist
    })
    expect(
      buildTsconfigAliasCandidates('@/mod', hit, 'packages/unreferenced/src/index.ts')[0]
    ).toBe('packages/unreferenced/src/mod.ts')
    expect(pathsExist).toHaveBeenCalledTimes(1)

    // Second lookup in same dir hits ancestor probe + graph cache without calling pathsExist again.
    await loadWorktreeTsconfigPaths('/repo', host.readFile, 'local', {
      importerRelativePath: 'packages/unreferenced/src/other.ts',
      pathsExist
    })
    expect(pathsExist).toHaveBeenCalledTimes(1)

    // Negative probe in a directory with no nested tsconfig is also cached.
    await loadWorktreeTsconfigPaths('/repo', host.readFile, 'local', {
      importerRelativePath: 'misc/deep/file.ts',
      pathsExist
    })
    expect(pathsExist).toHaveBeenCalledTimes(2)
    await loadWorktreeTsconfigPaths('/repo', host.readFile, 'local', {
      importerRelativePath: 'misc/deep/another.ts',
      pathsExist
    })
    expect(pathsExist).toHaveBeenCalledTimes(2)
  })

  it('rejects absolute and drive-qualified references before joining a nested configDir', () => {
    expect(resolveRelativeConfigPath('apps/admin', '/packages/lib', '/tsconfig.json')).toBeNull()
    expect(resolveRelativeConfigPath('apps/admin', 'C:/packages/lib', '/tsconfig.json')).toBeNull()
    expect(
      resolveRelativeConfigPath('apps/admin', 'd:\\packages\\lib', '/tsconfig.json')
    ).toBeNull()
    expect(resolveRelativeConfigPath('apps/admin', '../lib', '/tsconfig.json')).toBe(
      'apps/lib/tsconfig.json'
    )
  })

  it('preserves root-valued outDir: "." and lets it override an inherited outDir', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.base.json': `{ "compilerOptions": { "outDir": "dist" } }`,
      '/repo/tsconfig.json': `{
        "extends": "./tsconfig.base.json",
        "compilerOptions": { "outDir": ".", "paths": { "@/*": ["./src/*"] } }
      }`
    }
    const config = await loadWorktreeTsconfigPaths('/repo', async (p) =>
      p in files ? { content: files[p] } : null
    )
    const projects = config.projects ?? []
    expect(projects[0]?.scope.outDir).toBe('')
    expect(selectOwningProjectsForFile(projects, 'src/main.ts')).toEqual([])
  })

  it('applies extension checks to all include patterns including explicit .js globs', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{
        "include": ["src/*.ts", "src/*.js"],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`
    }
    const tsOnly = await loadWorktreeTsconfigPaths('/repo', async (p) =>
      p in files ? { content: files[p] } : null
    )
    expect(selectOwningProjectsForFile(tsOnly.projects ?? [], 'src/main.js')).toEqual([])
    expect(selectOwningProjectsForFile(tsOnly.projects ?? [], 'src/main.ts')).toHaveLength(1)

    clearTsconfigPathsCache()
    const withAllowJs = await loadWorktreeTsconfigPaths('/repo', async (p) =>
      p === '/repo/tsconfig.json'
        ? {
            content: `{
              "include": ["src/*.ts", "src/*.js"],
              "compilerOptions": { "allowJs": true, "paths": { "@/*": ["./src/*"] } }
            }`
          }
        : null
    )
    expect(selectOwningProjectsForFile(withAllowJs.projects ?? [], 'src/main.js')).toHaveLength(1)
  })

  it('applies extends precedence to the entire paths object including empty overrides', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.a.json': `{
        "compilerOptions": { "paths": { "@/view": ["./old/view.ts"] } }
      }`,
      '/repo/tsconfig.b.json': `{
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`,
      '/repo/tsconfig.json': `{
        "extends": ["./tsconfig.a.json", "./tsconfig.b.json"]
      }`,
      '/repo/apps/empty/tsconfig.json': `{
        "extends": "../../tsconfig.b.json",
        "compilerOptions": { "paths": {} }
      }`
    }
    const config = await loadWorktreeTsconfigPaths('/repo', async (p) =>
      p in files ? { content: files[p] } : null
    )
    // Later extends entry replaces paths wholesale, dropping @/view from tsconfig.a.json.
    expect(buildTsconfigAliasCandidates('@/view', config, 'src/index.ts')[0]).toBe('src/view.ts')
    expect(config.projects?.[0]?.rules.some((r) => r.prefix === '@/view')).toBe(false)

    const empty = await loadWorktreeTsconfigPaths(
      '/repo',
      async (p) => (p in files ? { content: files[p] } : null),
      'empty-test',
      { importerRelativePath: 'apps/empty/src/index.ts' }
    )
    const emptyProj = empty.projects?.find((p) => p.configPath === 'apps/empty/tsconfig.json')
    expect(emptyProj?.rules).toEqual([])
  })

  it('does not cache root or ancestor graphs when a dependency read rejects', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{ "extends": "./tsconfig.base.json" }`,
      '/repo/tsconfig.base.json': `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`,
      '/repo/packages/app/tsconfig.json': `{ "extends": "./tsconfig.shared.json", "include": ["src"] }`,
      '/repo/packages/app/tsconfig.shared.json': `{
        "compilerOptions": { "paths": { "@app/*": ["\${configDir}/src/*"] } }
      }`
    }
    let failBase = true
    const readFile = async (p: string) => {
      if (failBase && (p.endsWith('tsconfig.base.json') || p.endsWith('tsconfig.shared.json'))) {
        throw new Error('transient read failure')
      }
      return p in files ? { content: files[p] } : null
    }
    const first = await loadWorktreeTsconfigPaths('/repo', readFile, 'local', {
      importerRelativePath: 'packages/app/src/index.ts'
    })
    expect(buildTsconfigAliasCandidates('@/a', first, 'src/index.ts')).toEqual([])
    expect(buildTsconfigAliasCandidates('@app/a', first, 'packages/app/src/index.ts')).toEqual([])

    failBase = false
    const recovered = await loadWorktreeTsconfigPaths('/repo', readFile, 'local', {
      importerRelativePath: 'packages/app/src/index.ts'
    })
    expect(buildTsconfigAliasCandidates('@/a', recovered, 'src/index.ts')[0]).toBe('src/a.ts')
    expect(buildTsconfigAliasCandidates('@app/a', recovered, 'packages/app/src/index.ts')[0]).toBe(
      'packages/app/src/a.ts'
    )
  })

  it('discovers apps/web/tsconfig.json even when root references apps/web/tsconfig.tools.json', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{
        "files": [],
        "references": [{ "path": "./apps/web/tsconfig.tools.json" }]
      }`,
      '/repo/apps/web/tsconfig.tools.json': `{ "include": ["tools"] }`,
      '/repo/apps/web/tsconfig.json': `{
        "include": ["src", "main.ts"],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`
    }
    const { host, pathsExist } = createHost(files)
    const config = await loadWorktreeTsconfigPaths('/repo', host.readFile, 'local', {
      importerRelativePath: 'apps/web/main.ts',
      pathsExist
    })
    expect(buildTsconfigAliasCandidates('@/app', config, 'apps/web/main.ts')[0]).toBe(
      'apps/web/src/app.ts'
    )
  })

  it('continues ancestor discovery past nearer non-owning or binary configs', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{ "files": [] }`,
      '/repo/packages/app/src/tsconfig.json': `{ "include": ["tests"] }`,
      '/repo/packages/app/src/nested/tsconfig.json': `binary`,
      '/repo/packages/app/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`
    }
    const readFile = async (p: string) => {
      if (p.endsWith('nested/tsconfig.json')) {
        return { content: '', isBinary: true }
      }
      return p in files ? { content: files[p] } : null
    }
    const pathsExist = async (paths: string[]) => paths.map((p) => p in files)
    const config = await loadWorktreeTsconfigPaths('/repo', readFile, 'local', {
      importerRelativePath: 'packages/app/src/nested/main.ts',
      pathsExist
    })
    expect(
      buildTsconfigAliasCandidates('@/util', config, 'packages/app/src/nested/main.ts')[0]
    ).toBe('packages/app/src/util.ts')
  })

  it('does not cache indeterminate probePathsExist results', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{ "files": [] }`,
      '/repo/packages/app/tsconfig.json': `{
        "include": ["src"],
        "compilerOptions": { "paths": { "@/*": ["./src/*"] } }
      }`
    }
    const { host } = createHost(files)
    let indeterminate = true
    const probePathsExist = vi.fn(async (paths: string[]) =>
      paths.map((p) =>
        p.endsWith('packages/app/tsconfig.json') ? (indeterminate ? null : true) : false
      )
    )
    const first = await loadWorktreeTsconfigPaths('/repo', host.readFile, 'local', {
      importerRelativePath: 'packages/app/src/main.ts',
      probePathsExist
    })
    expect(buildTsconfigAliasCandidates('@/x', first, 'packages/app/src/main.ts')).toEqual([])
    expect(probePathsExist).toHaveBeenCalledTimes(1)

    indeterminate = false
    const second = await loadWorktreeTsconfigPaths('/repo', host.readFile, 'local', {
      importerRelativePath: 'packages/app/src/main.ts',
      probePathsExist
    })
    expect(buildTsconfigAliasCandidates('@/x', second, 'packages/app/src/main.ts')[0]).toBe(
      'packages/app/src/x.ts'
    )
    expect(probePathsExist).toHaveBeenCalledTimes(2)
  })

  it('reads sibling references concurrently and stops further reads on abort without caching', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{
        "files": [],
        "references": [{ "path": "./apps/a" }, { "path": "./apps/b" }]
      }`,
      '/repo/apps/a/tsconfig.json': `{ "include": ["src"], "compilerOptions": { "paths": { "@a/*": ["./src/*"] } } }`,
      '/repo/apps/b/tsconfig.json': `{ "include": ["src"], "compilerOptions": { "paths": { "@b/*": ["./src/*"] } } }`
    }
    const started: string[] = []
    let releaseA!: () => void
    let releaseB!: () => void
    const gateA = new Promise<void>((resolve) => (releaseA = resolve))
    const gateB = new Promise<void>((resolve) => (releaseB = resolve))

    const concurrent = loadWorktreeTsconfigPaths('/repo', async (p) => {
      started.push(p)
      if (p.endsWith('apps/a/tsconfig.json')) {
        await gateA
      } else if (p.endsWith('apps/b/tsconfig.json')) {
        await gateB
      }
      return p in files ? { content: files[p] } : null
    })
    await vi.waitFor(() => {
      expect(started).toContain('/repo/apps/a/tsconfig.json')
      expect(started).toContain('/repo/apps/b/tsconfig.json')
    })
    releaseA()
    releaseB()
    const loaded = await concurrent
    expect(buildTsconfigAliasCandidates('@a/x', loaded, 'apps/a/src/main.ts')[0]).toBe(
      'apps/a/src/x.ts'
    )
    expect(buildTsconfigAliasCandidates('@b/x', loaded, 'apps/b/src/main.ts')[0]).toBe(
      'apps/b/src/x.ts'
    )

    clearTsconfigPathsCache()
    const controller = new AbortController()
    const abortStarted: string[] = []
    let readCount = 0
    const aborted = await loadWorktreeTsconfigPaths(
      '/repo',
      async (p) => {
        abortStarted.push(p)
        readCount += 1
        if (p.endsWith('apps/a/tsconfig.json')) {
          controller.abort()
        }
        return p in files ? { content: files[p] } : null
      },
      'local',
      { signal: controller.signal }
    )
    expect(aborted.rules).toEqual([])
    expect(abortStarted).not.toContain('/repo/apps/b/tsconfig.json')
    const afterAbort = readCount
    const fresh = await loadWorktreeTsconfigPaths('/repo', async (p) => {
      readCount += 1
      return p in files ? { content: files[p] } : null
    })
    expect(readCount).toBeGreaterThan(afterAbort)
    expect(buildTsconfigAliasCandidates('@a/x', fresh, 'apps/a/src/main.ts')[0]).toBe(
      'apps/a/src/x.ts'
    )
  })

  it('skips malformed nested configs while valid empty configs keep default ownership', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{ "files": [] }`,
      '/repo/apps/admin/tsconfig.json': `{ "include": ["src"], "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`,
      '/repo/apps/admin/src/tsconfig.json': `{`
    }
    const { host } = createHost(files)
    const malformed = await loadWorktreeTsconfigPaths('/repo', host.readFile, 'local', {
      importerRelativePath: 'apps/admin/src/page.ts',
      pathsExist: host.pathsExist
    })
    expect(buildTsconfigAliasCandidates('@/util', malformed, 'apps/admin/src/page.ts')[0]).toBe(
      'apps/admin/src/util.ts'
    )
    clearTsconfigPathsCache()
    files['/repo/apps/admin/src/tsconfig.json'] = `{}`
    const emptyValid = await loadWorktreeTsconfigPaths('/repo', host.readFile, 'local', {
      importerRelativePath: 'apps/admin/src/page.ts',
      pathsExist: host.pathsExist
    })
    expect(buildTsconfigAliasCandidates('@/util', emptyValid, 'apps/admin/src/page.ts')).toEqual([])
  })

  it('marks cold passive root fallback incomplete and uses cached app owner on retry', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{ "include": ["**/*"], "compilerOptions": { "paths": { "@/*": ["./root/*"] } } }`,
      '/repo/apps/admin/tsconfig.json': `{ "include": ["src"], "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`,
      '/repo/root/util.ts': `export const util = 'root'\n`,
      '/repo/apps/admin/src/util.ts': `export const util = 'admin'\n`
    }
    const { host } = createHost(files)
    const probePathsExist = vi.fn(async (paths: string[]) => paths.map((p) => p in files))
    host.probePathsExist = probePathsExist
    let incompleteCalls = 0
    const baseReq = {
      worktreePath: '/repo',
      filePath: '/repo/apps/admin/src/page.ts',
      relativePath: 'apps/admin/src/page.ts',
      languageId: 'typescript',
      sourceText: "import { util } from '@/util'\n",
      lineText: "import { util } from '@/util'",
      lineNumber: 1,
      column: 24,
      symbolName: 'util',
      passive: true,
      disableWorkspaceSearch: true
    }
    const cold = await resolveSymbolDefinitions(
      { ...baseReq, onIncomplete: () => void (incompleteCalls += 1) },
      host
    )
    expect([cold[0]?.relativePath, incompleteCalls]).toEqual(['root/util.ts', 1])
    expect(probePathsExist).not.toHaveBeenCalled()
    const active = await resolveSymbolDefinitions({ ...baseReq, passive: false }, host)
    expect(active[0]?.relativePath).toBe('apps/admin/src/util.ts')
    expect(probePathsExist).toHaveBeenCalledTimes(1)
    const warm = await resolveSymbolDefinitions(baseReq, host)
    expect(warm[0]?.relativePath).toBe('apps/admin/src/util.ts')
    expect(probePathsExist).toHaveBeenCalledTimes(1)
  })

  it('fills project slots when an earlier reference is missing', async () => {
    const refs = [
      ...Array.from({ length: 31 }, (_, i) => ({ path: `./pkgs/p${i}` })),
      { path: './pkgs/last/tsconfig.app.json' }
    ]
    const files: Record<string, string> = {
      '/repo/tsconfig.json': JSON.stringify({ files: [], references: refs })
    }
    for (let i = 1; i < 31; i += 1) {
      files[`/repo/pkgs/p${i}/tsconfig.json`] = JSON.stringify({
        include: ['src'],
        compilerOptions: { paths: { [`@p${i}/*`]: ['./src/*'] } }
      })
    }
    files['/repo/pkgs/last/tsconfig.app.json'] = JSON.stringify({
      include: ['src'],
      compilerOptions: { paths: { '@last/*': ['./src/*'] } }
    })
    const config = await loadWorktreeTsconfigPaths('/repo', createHost(files).host.readFile)
    expect(buildTsconfigAliasCandidates('@last/x', config, 'pkgs/last/src/main.ts')[0]).toBe(
      'pkgs/last/src/x.ts'
    )
  })

  it('prevents an older out-of-order unshared load from overwriting a newer cached graph', async () => {
    let releaseOld!: () => void
    const oldGate = new Promise<void>((resolve) => (releaseOld = resolve))
    let readOld = false
    const slowOld = loadWorktreeTsconfigPaths(
      '/repo',
      async (p) => {
        if (p !== '/repo/tsconfig.json') {
          return null
        }
        readOld = true
        await oldGate
        return { content: `{ "compilerOptions": { "paths": { "@/*": ["./old/*"] } } }` }
      },
      'local',
      { signal: new AbortController().signal }
    )
    await vi.waitFor(() => expect(readOld).toBe(true))
    const fastNew = await loadWorktreeTsconfigPaths('/repo', async (p) =>
      p === '/repo/tsconfig.json'
        ? { content: `{ "compilerOptions": { "paths": { "@/*": ["./new/*"] } } }` }
        : null
    )
    expect(buildTsconfigAliasCandidates('@/x', fastNew)[0]).toBe('new/x.ts')
    releaseOld()
    await slowOld
    expect(
      buildTsconfigAliasCandidates(
        '@/x',
        await loadWorktreeTsconfigPaths('/repo', async () => null)
      )[0]
    ).toBe('new/x.ts')
  })

  it('does not cache indeterminate discovery or passive budget misses in definition resolution', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': `{ "include": ["**/*"], "compilerOptions": { "paths": { "@/*": ["./root/*"] } } }`,
      '/repo/apps/admin/tsconfig.json': `{ "include": ["src"], "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`,
      '/repo/root/util.ts': `export function util() { return 'root' }\n`,
      '/repo/apps/admin/src/util.ts': `export function util() { return 'admin' }\n`
    }
    let indeterminate = true
    const { host } = createHost(files)
    host.probePathsExist = vi.fn(async (paths: string[]) =>
      paths.map((p) =>
        p.endsWith('apps/admin/tsconfig.json') ? (indeterminate ? null : true) : false
      )
    )
    host.findDefinitions = async (_g, content, symbol) =>
      content.includes(`function ${symbol}`)
        ? [{ line: 1, column: 17, endLine: 1, endColumn: 17 + symbol.length }]
        : []
    let incompleteCount = 0
    const specReq = {
      worktreePath: '/repo',
      filePath: '/repo/apps/admin/src/page.ts',
      relativePath: 'apps/admin/src/page.ts',
      languageId: 'typescript',
      sourceText: "import { util } from '@/util'\nutil()\n",
      lineText: "import { util } from '@/util'",
      lineNumber: 1,
      column: 24,
      symbolName: 'util',
      disableWorkspaceSearch: true,
      onIncomplete: () => void (incompleteCount += 1)
    }
    const symReq = { ...specReq, lineText: 'util()', lineNumber: 2, column: 2 }
    expect((await resolveSymbolDefinitions(specReq, host))[0]?.relativePath).toBe('root/util.ts')
    expect((await resolveSymbolDefinitions(symReq, host))[0]?.relativePath).toBe('root/util.ts')
    expect(incompleteCount).toBe(2)
    indeterminate = false
    expect((await resolveSymbolDefinitions(specReq, host))[0]?.relativePath).toBe(
      'apps/admin/src/util.ts'
    )
    expect((await resolveSymbolDefinitions(symReq, host))[0]?.relativePath).toBe(
      'apps/admin/src/util.ts'
    )

    clearTsconfigPathsCache()
    clearDefinitionResolutionCache()
    const refs = [
      ...Array.from({ length: 17 }, (_, i) => ({ path: `./pkgs/p${i}` })),
      { path: './pkgs/p17/tsconfig.app.json' }
    ]
    const bigFiles: Record<string, string> = {
      '/big/tsconfig.json': JSON.stringify({ files: [], references: refs }),
      '/big/pkgs/p0/src/x.ts': `export const x = 0\n`,
      '/big/pkgs/p17/tsconfig.app.json': JSON.stringify({
        include: ['src'],
        compilerOptions: { paths: { '@/*': ['./src/*'] } }
      }),
      '/big/pkgs/p17/src/x.ts': `export const x = 17\n`
    }
    for (let i = 0; i < 17; i += 1) {
      bigFiles[`/big/pkgs/p${i}/tsconfig.json`] = JSON.stringify({
        include: ['src'],
        compilerOptions: { paths: { '@/*': ['./src/*'] } }
      })
    }
    const bigHost = createHost(bigFiles).host
    let bigIncomplete = 0
    const bigReq = {
      worktreePath: '/big',
      filePath: '/big/pkgs/p17/src/main.ts',
      relativePath: 'pkgs/p17/src/main.ts',
      languageId: 'typescript',
      sourceText: "import { x } from '@/x'\n",
      lineText: "import { x } from '@/x'",
      lineNumber: 1,
      column: 21,
      symbolName: 'x',
      passive: true,
      disableWorkspaceSearch: true,
      onIncomplete: () => void (bigIncomplete += 1)
    }
    expect(await resolveSymbolDefinitions(bigReq, bigHost)).toEqual([])
    expect(bigIncomplete).toBe(2)
    expect(
      (await resolveSymbolDefinitions({ ...bigReq, passive: false }, bigHost))[0]?.relativePath
    ).toBe('pkgs/p17/src/x.ts')
  })

  it('rebases inherited paths to the effective baseUrl from extends', async () => {
    const files: Record<string, string> = {
      '/repo/bases/aliases.json': `{ "compilerOptions": { "paths": { "@/*": ["./*"] } } }`,
      '/repo/bases/url.json': `{ "compilerOptions": { "baseUrl": "../appbase" } }`,
      '/repo/tsconfig.json': `{ "extends": ["./bases/aliases.json", "./bases/url.json"] }`
    }
    const config = await loadWorktreeTsconfigPaths('/repo', createHost(files).host.readFile)
    expect(buildTsconfigAliasCandidates('@/util', config, 'src/main.ts')[0]).toBe('appbase/util.ts')
  })

  it('caps concurrent reads across the graph and returns empty when aborted during ancestor discovery', async () => {
    const files: Record<string, string> = {
      '/repo/tsconfig.json': JSON.stringify({
        files: [],
        references: ['a', 'b', 'c', 'd'].map((app) => ({ path: `./apps/${app}` }))
      }),
      '/repo/base1.json': `{ "compilerOptions": { "paths": { "@1/*": ["./one/*"] } } }`,
      '/repo/base2.json': `{ "compilerOptions": { "paths": { "@2/*": ["./two/*"] } } }`
    }
    for (const app of ['a', 'b', 'c', 'd']) {
      files[`/repo/apps/${app}/tsconfig.json`] = JSON.stringify({
        extends: ['../../base1.json', '../../base2.json'],
        include: ['src']
      })
    }
    let inFlight = 0
    let peak = 0
    await loadWorktreeTsconfigPaths('/repo', async (p) => {
      peak = Math.max(peak, (inFlight += 1))
      await Promise.resolve()
      await Promise.resolve()
      inFlight -= 1
      return p in files ? { content: files[p] } : null
    })
    expect(peak).toBeLessThanOrEqual(4)
    clearTsconfigPathsCache()
    const abortController = new AbortController()
    const aborted = await loadWorktreeTsconfigPaths(
      '/repo2',
      async (p) =>
        p === '/repo2/tsconfig.json'
          ? { content: `{ "compilerOptions": { "paths": { "@/*": ["./root/*"] } } }` }
          : null,
      'local',
      {
        importerRelativePath: 'apps/admin/src/page.ts',
        signal: abortController.signal,
        probePathsExist: async () => {
          abortController.abort()
          return [false, false]
        }
      }
    )
    expect(aborted.rules).toEqual([])
  })
})
