import { globSync, readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { availableParallelism } from 'node:os'
import { posix, resolve } from 'node:path'
import { normalizePath, transformWithOxc, type Plugin } from 'vite'
import { configDefaults, defaultExclude, defineConfig, type ViteUserConfig } from 'vitest/config'
import {
  UNIT_INCLUDE,
  UNIT_EXCLUDE,
  VENDORED_XTERM_TESTS,
  UNIT_SETUP_FILES
} from './scripts/ci/unit-selection/dependency-graph/ci-unit-files.mjs'
import TimingSequencer from './scripts/ci/sharding/ci-unit-sequencer.mjs'
import {
  filesSafeToShareWorker,
  workerFilePatterns
} from './scripts/test-runtime/execution-policy/vitest-shared-worker-files.mjs'
import { gitFixtureConfigEnv } from './scripts/test-runtime/environment/vitest-git-fixture-config-env.mjs'
import RuntimeSequencer from './scripts/test-runtime/execution-policy/vitest-runtime-sequencer.mjs'
import { getNodeRuntimeInclude } from './scripts/test-runtime/sqlite-admission/vitest-node-runtime-files.mjs'
import { nodeRuntimePool } from './scripts/test-runtime/node-worker/vitest-node-runtime-pool.ts'
import { selectedUnitFiles } from './scripts/test-runtime/execution-policy/vitest-run-filters.mjs'
import { createWorkspaceSourceResolver } from './scripts/workspace/source-exports/workspace-source-exports.mjs'
import { moduleCacheResolutionKey } from './scripts/test-runtime/module-cache/vitest-module-cache-resolution-key.ts'
import { vitestReactCompiler } from './build-plugins/vitest-react-compiler.ts'

const selectedFiles = selectedUnitFiles()
const nodeRuntimePaths = process.versions.bun ? getNodeRuntimeInclude({ files: selectedFiles }) : []
const nodeRuntimeInclude = workerFilePatterns(nodeRuntimePaths)
// A filtered local run routes and globs only the files it can select, not the whole suite.
const scopedFiles = process.env.CI ? undefined : selectedFiles
const nodeRuntimeFiles = new Set(nodeRuntimePaths.map((file) => file.replaceAll('\\', '/')))
const nodeRuntimeGlobs = nodeRuntimePaths.filter((file) => file.includes('*'))
const isNodeRuntimeFile = (file: string) =>
  nodeRuntimeFiles.has(file) || nodeRuntimeGlobs.some((glob) => posix.matchesGlob(file, glob))
const scopedRuntimeFiles = scopedFiles?.filter((file) => !isNodeRuntimeFile(file))
const runtimeInclude = scopedRuntimeFiles ? workerFilePatterns(scopedRuntimeFiles) : UNIT_INCLUDE
const balancedShards = process.env.ORCA_BALANCE_UNIT_SHARDS === '1'
// An Orca terminal publishes its WSL hosts gate to children; empty reads as unset, so tests resolve their own.
// Direct vitest runs must not reveal or focus windows, as `pnpm test` already ensures.
const testEnv = {
  ...gitFixtureConfigEnv(),
  ORCA_WSL_HOSTS_GATE_STATE: '',
  ORCA_BACKGROUND_LAUNCH: '1'
}
const moduleCachePath = process.env.ORCA_UNIT_MODULE_CACHE_PATH
const localeUrlPrefix = '\0orca-locale:'
const phoneContractPattern = /\/mobile\/src\/.*\.(?:ts|tsx)(?:\?.*)?$/
const patchedNoTestFoundLoggers = new WeakSet<object>()
const transforms = {
  // Auto-discovery climbs past the repo for files no in-repo tsconfig owns, into an enclosing checkout.
  tsconfig: resolve(import.meta.dirname, 'tsconfig.vitest-transform.json'),
  oxc: { exclude: [/\.js$/, phoneContractPattern] },
  plugins: [
    {
      // Summarize per-file worker routing arrays so filter misses do not dump ~1 MB of paths.
      name: 'compact-no-test-found-output',
      configureVitest({ vitest }) {
        if (patchedNoTestFoundLoggers.has(vitest.logger)) {
          return
        }
        patchedNoTestFoundLoggers.add(vitest.logger)
        const original = vitest.logger.printNoTestFound.bind(vitest.logger)
        vitest.logger.printNoTestFound = (filters) => {
          const restored = vitest.projects.map((project) => {
            const { include, exclude } = project.config
            if (scopedFiles) {
              project.config.include = UNIT_INCLUDE
            } else if (include && include.length > UNIT_INCLUDE.length) {
              project.config.include = [`(${include.length} worker routing patterns)`]
            }
            if (exclude && exclude.length > testOptions.exclude.length) {
              project.config.exclude = [
                ...testOptions.exclude,
                `(${exclude.length - testOptions.exclude.length} worker routing patterns)`
              ]
            }
            return () => {
              project.config.include = include
              project.config.exclude = exclude
            }
          })
          try {
            original(filters)
          } finally {
            for (const restore of restored) {
              restore()
            }
          }
        }
      }
    } satisfies Plugin,
    {
      // These plain TS consumers need no Expo app configuration in root-only installs.
      name: 'phone-contract-oxc',
      enforce: 'pre',
      async transform(source, id) {
        const filename = normalizePath(id.split('?')[0])
        if (!phoneContractPattern.test(filename)) {
          return null
        }
        const result = await transformWithOxc(source, filename, { tsconfig: false })
        for (const warning of result.warnings) {
          this.warn(warning)
        }
        return { code: result.code, map: result.map }
      }
    } satisfies Plugin,
    ...(moduleCachePath ? [moduleCacheResolutionKey()] : []),
    ...vitestReactCompiler(),
    {
      // Unit tests have no asset server; retain real catalog parsing through fetch(data:).
      name: 'locale-catalog-test-assets',
      enforce: 'pre' as const,
      resolveId(source, importer) {
        if (
          !source.endsWith('.json?url') ||
          !importer ||
          !normalizePath(importer).endsWith('/src/renderer/src/i18n/i18n.ts')
        ) {
          return null
        }
        // Keep Vite from hashing every JSON file and caching its multi-megabyte data URL.
        const locale = /^\.\/locales\/([A-Za-z-]+)\.json\?url$/.exec(source)
        return locale ? `${localeUrlPrefix}${locale[1]}` : null
      },
      load(id: string) {
        const normalized = normalizePath(id)
        if (normalized.endsWith('/@pierre/highlights/dist/highlights.wasm?url')) {
          const wasm = readFileSync(id.slice(0, -4)).toString('base64')
          return `export default ${JSON.stringify(`data:application/wasm;base64,${wasm}`)}`
        }
        if (/\/@vscode\/tree-sitter-wasm\/wasm\/[A-Za-z0-9_-]+\.wasm\?url$/.test(normalized)) {
          const fileName = normalized.slice(normalized.lastIndexOf('/') + 1, -4)
          return [
            `import { createRequire } from 'node:module'`,
            `const require = createRequire(import.meta.url)`,
            `export default require.resolve(${JSON.stringify(`@vscode/tree-sitter-wasm/wasm/${fileName}`)})`
          ].join('\n')
        }
        if (id.startsWith(localeUrlPrefix)) {
          const file = `${id.slice(localeUrlPrefix.length)}.json`
          this.addWatchFile(resolve('src/renderer/src/i18n/locales', file))
          return [
            `import { readFileSync } from 'node:fs'`,
            `import { join } from 'node:path'`,
            `const file = join(process.cwd(), 'src/renderer/src/i18n/locales', ${JSON.stringify(file)})`,
            `export default 'data:application/json;base64,' + readFileSync(file, 'base64')`
          ].join('\n')
        }
        if (/\/i18n\/locales\/[A-Za-z-]+\.json\?url$/.test(normalized)) {
          const catalog = readFileSync(id.slice(0, -4)).toString('base64')
          return `export default ${JSON.stringify(`data:application/json;base64,${catalog}`)}`
        }
        // Main reads `?asset` catalogs from disk; emit no absolute path so cached transforms stay relocatable.
        const asset = /[\\/]i18n[\\/]locales[\\/]([A-Za-z-]+\.json)\?asset$/.exec(id)
        if (asset) {
          const file = JSON.stringify(asset[1])
          return [
            `import { join } from 'node:path'`,
            `import { fileURLToPath } from 'node:url'`,
            `const url = new URL(${JSON.stringify(`./${asset[1]}`)}, import.meta.url)`,
            `export default url.protocol === 'file:' ? fileURLToPath(url) : join(process.cwd(), 'src/renderer/src/i18n/locales', ${file})`
          ].join('\n')
        }
        return null
      }
    } satisfies Plugin
  ],
  define: {
    ORCA_FEATURE_WALL_ENABLED: 'true',
    // Why: tests only interpolate it; they must not depend on the checkout's HEAD.
    ORCA_BUILD_COMMIT: JSON.stringify('0'.repeat(40)),
    ORCA_DEFAULT_WORKER_IMAGE: JSON.stringify(''),
    ORCA_DEFAULT_WORKER_CHART: JSON.stringify(''),
    // A dark switch set to 'main' in the env (`ORCA_SIDEBAR_INPUTS=main pnpm vitest`) is on in tests.
    ...createRequire(import.meta.url)('./dark-build-switches.cjs').turnedOnDarkBuildDefines()
  },
  resolve: {
    alias: [
      ...(process.env.ORCA_UNIT_ZOD_BUNDLE
        ? [{ find: /^zod$/, replacement: process.env.ORCA_UNIT_ZOD_BUNDLE }]
        : []),
      ...createWorkspaceSourceResolver().aliases,
      // For tests that load mobile code: mobile's own package.json hides the root `#shared/*`.
      { find: '#shared', replacement: resolve('src/shared') },
      { find: '@renderer', replacement: resolve('src/renderer/src') },
      { find: '@', replacement: resolve('src/renderer/src') },
      { find: 'fs/promises', replacement: 'node:fs/promises' },
      { find: 'fs', replacement: 'node:fs' },
      { find: 'os', replacement: 'node:os' }
    ]
  }
}
const testOptions = {
  environment: 'node',
  clearMocks: false,
  ...(balancedShards ? { silent: 'passed-only' as const } : {}),
  // Keyed by ci-unit-module-cache.mjs in CI and vitest-local-module-cache.mjs locally.
  fsModuleCache: Boolean(moduleCachePath),
  ...(moduleCachePath ? { fsModuleCachePath: moduleCachePath } : {}),
  env: { ...testEnv, ORCA_VITEST_RUNTIME: 'node' },
  // Vite reaches vendored xterm by its path in src/, so name its built files as a dependency.
  server: {
    deps: { inline: ['zod'], external: [/\/src\/packages\/xterm\/(?:.+\/)?lib(?:-headless)?\//] }
  },
  // Node's storage globals and V8 retention checks require the existing child flags.
  execArgv: [
    '--no-experimental-webstorage',
    '--expose-gc',
    '--require',
    resolve('config/scripts/test-runtime/node-worker/vitest-worker-parent-exit.cjs')
  ],
  setupFiles: UNIT_SETUP_FILES.map((file) => resolve(file)),
  include: UNIT_INCLUDE,
  exclude: balancedShards ? UNIT_EXCLUDE : [...defaultExclude, VENDORED_XTERM_TESTS],
  hookTimeout: 60_000,
  testTimeout: 30_000,
  // Each worker holds a large module graph; uncapped local runs exhausted laptop memory.
  ...(process.env.CI
    ? {}
    : {
        maxWorkers:
          process.platform === 'win32'
            ? 4
            : Math.max(1, Math.min(6, Math.floor(availableParallelism() / 2)))
      })
}
// Linux unit shards and their cache warmer need the same transform graph.
const shareViteServer =
  !process.env.CI || (process.platform === 'linux' && Boolean(moduleCachePath))
const projectDefaults = shareViteServer
  ? { test: { exclude: testOptions.exclude, setupFiles: [] } }
  : { extends: false, ...transforms, test: testOptions }
const nodeProject = {
  ...projectDefaults,
  test: {
    ...projectDefaults.test,
    name: process.versions.bun ? 'node-runtime' : 'node',
    env: { ...testEnv, ORCA_VITEST_RUNTIME: process.versions.bun ? 'node-runtime' : 'node' },
    include: !process.versions.bun
      ? runtimeInclude
      : scopedFiles
        ? workerFilePatterns(scopedFiles.filter(isNodeRuntimeFile))
        : nodeRuntimeInclude,
    sequence: { groupOrder: 1 },
    ...(process.versions.bun
      ? { pool: 'node-runtime', poolRunner: nodeRuntimePool }
      : { pool: 'forks' })
  }
}
const bunProject = {
  ...projectDefaults,
  test: {
    ...projectDefaults.test,
    name: 'bun',
    env: { ...testEnv, ORCA_VITEST_RUNTIME: 'bun' },
    pool: 'forks',
    include: runtimeInclude,
    exclude: [...testOptions.exclude, ...nodeRuntimeInclude],
    sequence: { groupOrder: 1 }
  }
}
// Why annotated: the inferred type names Rolldown's private SourceMap binding, which a composite project cannot emit.
export const vitestBaseConfig: ViteUserConfig = {
  ...transforms,
  test: {
    ...testOptions,
    // A finished file's background log can lose the race with worker teardown; only that log line is lost.
    onUnhandledError: (error) =>
      !(error.name === 'EnvironmentTeardownError' && error.message.includes('"onUserConsoleLog"')),
    // Single-project configs (performance contracts) keep the Windows cap in CI too.
    ...(process.platform === 'win32' ? { maxWorkers: 4 } : {})
  }
}

// Raw runs skip the pinned Bun and the shared transform cache, which doubles their CPU.
function refuseRawVitest() {
  const {
    CI,
    ORCA_ALLOW_RAW_VITEST,
    ORCA_TEST_NODE_EXECUTABLE,
    npm_lifecycle_event,
    VITEST_VSCODE
  } = process.env
  if (
    !CI &&
    !ORCA_ALLOW_RAW_VITEST &&
    !ORCA_TEST_NODE_EXECUTABLE &&
    !npm_lifecycle_event &&
    !VITEST_VSCODE
  ) {
    throw new Error(
      'Run tests with `pnpm test <file> --maxWorkers=2`, or without pnpm: `node config/scripts/test-runtime/execution-policy/run-vitest.mjs run --config config/vitest.config.ts <file>`. ORCA_ALLOW_RAW_VITEST=1 allows raw vitest.'
    )
  }
}

export default defineConfig(() => {
  refuseRawVitest()
  // Files whose state the per-file reset can undo share one worker's module cache instead of
  // re-importing thousands of modules each. ORCA_VITEST_ISOLATE_EVERY_FILE=1 turns it off.
  // Windows workers that keep native addons (process tree, ConPTY) across files die of heap
  // corruption (0xC0000374); production code loads them lazily, so the file scan can't see them.
  const runtimeProject = process.versions.bun ? bunProject : nodeProject
  const sharedWorkerFiles =
    process.env.ORCA_VITEST_ISOLATE_EVERY_FILE === '1' || process.platform === 'win32'
      ? []
      : filesSafeToShareWorker(
          process.cwd(),
          scopedRuntimeFiles ??
            globSync(UNIT_INCLUDE, { exclude: testOptions.exclude })
              .map((file) => file.replaceAll('\\', '/'))
              .filter((file) => !nodeRuntimeFiles.has(file)),
          [
            { find: '#shared', replacement: resolve('src/shared') },
            { find: '@renderer', replacement: resolve('src/renderer/src') },
            { find: '@', replacement: resolve('src/renderer/src') }
          ]
        )
  const sharedPatterns = workerFilePatterns(sharedWorkerFiles)
  const sharedProjects =
    sharedPatterns.length > 0
      ? [
          {
            ...runtimeProject,
            test: {
              ...runtimeProject.test,
              name: `${runtimeProject.test.name}-shared`,
              include: sharedPatterns,
              isolate: false,
              runner: resolve(
                'config/scripts/test-runtime/execution-policy/vitest-shared-worker-setup-runner.mjs'
              ),
              setupFiles: [
                ...runtimeProject.test.setupFiles,
                resolve(
                  'config/scripts/test-runtime/environment/vitest-shared-worker-file-reset.mjs'
                )
              ]
            }
          }
        ]
      : []
  runtimeProject.test.exclude = [
    ...(runtimeProject.test.exclude ?? testOptions.exclude),
    ...sharedPatterns
  ]
  const projects = [...(process.versions.bun ? [bunProject] : []), nodeProject, ...sharedProjects]

  return {
    ...vitestBaseConfig,
    test: {
      ...vitestBaseConfig.test,
      // Vitest concatenates arrays when a project inherits its parent.
      ...(shareViteServer ? { include: [], exclude: [] } : {}),
      forceRerunTriggers: [
        ...configDefaults.forceRerunTriggers,
        '**/pnpm-lock.yaml',
        '**/pnpm-workspace.yaml',
        '**/config/**',
        '**/patches/**',
        '**/src/packages/**'
      ],
      sequence: { sequencer: balancedShards ? TimingSequencer : RuntimeSequencer },
      ...(balancedShards
        ? {
            reporters: [
              'default',
              resolve('config/scripts/ci/sharding/ci-unit-timing-reporter.mjs')
            ]
          }
        : {}),
      projects
    }
  }
})
