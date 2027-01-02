import { WORKER_THREAD_ENTRY_NAMES } from './worker-thread-entry-names'
import { isBuiltin } from 'node:module'
import type { Plugin, Rollup } from 'vite'
import {
  auditBuiltCliOutMainEntries,
  auditBuiltOutMainEntries,
  type BuiltChunkCache,
  ELECTRON_REQUIRE_RE,
  isDaemonHostEntry,
  isDaemonOnlyChunkFile,
  isHostBootstrapModule,
  MAIN_ONLY_CHUNK_RE,
  SHARED_DAEMON_CHUNK_NAMES
} from './built-main-entry-isolation'
import { CLI_MAIN_ENTRY_NAMES } from './cli-main-entry-names'
import { collectChunkClosure } from './main-chunk-isolation-guard'
import {
  DEFAULT_SMOKE_TIMINGS,
  smokeLoadCliEntriesPreserveEnv,
  smokeLoadDaemonEntry,
  type SmokeTimings
} from './plain-node-entry-smoke-guard'

export type { SmokeTimings }

type NormalizedInputOptions = Rollup.NormalizedInputOptions
type NormalizedOutputOptions = Rollup.NormalizedOutputOptions
type OutputBundle = Rollup.OutputBundle
type OutputChunk = Rollup.OutputChunk

// A shared-chunk Electron import killed plain-Node daemons in v1.4.129-rc.1 (#7642).
// Scan every reachable fork/worker chunk for Electron requires; smoke-load daemon-entry and CLI entries.

// Plain-Node processes and CLI modules cannot load Electron's API.
const PLAIN_NODE_ENTRY_NAMES: readonly string[] = [
  'backend-entry',
  'browser-extension-native-host-supervisor-entry',
  'daemon-entry',
  'daemon-relay-entry',
  'parcel-watcher-process-entry',
  // Utility process on desktop, forked child in orcad.
  'stt-worker',
  'utility-worker-host-entry',
  'session-scanner-service-entry',
  'cloud-chat-bridge-entry',
  'computer-sidecar',
  'wsl-transcript-fs-process-entry',
  'orcad/orcad-local-serve-selection-entry',
  // ELECTRON_RUN_AS_NODE plugin worker host; it now bundles sucrase for TypeScript workers.
  'plugin-host-entry',
  ...CLI_MAIN_ENTRY_NAMES
]

export const GUARDED_ENTRY_NAMES: readonly string[] = [
  ...PLAIN_NODE_ENTRY_NAMES,
  ...WORKER_THREAD_ENTRY_NAMES
]

const workerEntries = new Set<string>(WORKER_THREAD_ENTRY_NAMES)
const cliEntries = new Set<string>(CLI_MAIN_ENTRY_NAMES)

const ELECTRON_MAIN_ENTRY_NAMES = new Set(['index', 'electron-backend-entry'])

// Pin guarded names to Rollup inputs in both directions so neither renames nor new worker entries silently escape the guard.
function assertEntryNamesAreRollupInputs(input: NormalizedInputOptions['input']): void {
  if (typeof input === 'string' || Array.isArray(input)) {
    return
  }
  const inputNames = new Set(Object.keys(input))
  const missing = GUARDED_ENTRY_NAMES.filter((name) => !inputNames.has(name))
  if (missing.length > 0) {
    throw new Error(
      `[plain-node-entry-guard] guarded ${missing.map((name) => `"${name}"`).join(', ')} ` +
        `${missing.length === 1 ? 'is not a rollup input' : 'are not rollup inputs'} anymore. ` +
        `Update PLAIN_NODE_ENTRY_NAMES/WORKER_THREAD_ENTRY_NAMES in plain-node-entry-guard.ts to ` +
        `the current entry names — a stale name silently stops guarding that entry.`
    )
  }
  const guardedSet = new Set<string>(GUARDED_ENTRY_NAMES)
  const unguarded = [...inputNames].filter(
    (name) => !ELECTRON_MAIN_ENTRY_NAMES.has(name) && !guardedSet.has(name)
  )
  if (unguarded.length > 0) {
    throw new Error(
      `[plain-node-entry-guard] rollup ${unguarded.length === 1 ? 'input' : 'inputs'} ` +
        `${unguarded.map((name) => `"${name}"`).join(', ')} ` +
        `${unguarded.length === 1 ? 'is' : 'are'} not registered in ` +
        `PLAIN_NODE_ENTRY_NAMES or WORKER_THREAD_ENTRY_NAMES. Every non-index main-build entry ` +
        `must be guarded so it stays isolated from Electron and main-startup/main-lazy chunks.`
    )
  }
}

function assertEntryIsolation(
  entryName: string,
  entry: OutputChunk,
  byFileName: Map<string, OutputChunk>,
  electronFreeChunkCode: Map<OutputChunk, string>,
  hostModules: ReadonlyMap<string, string>
): void {
  const runtime = workerEntries.has(entryName) ? 'worker thread' : 'plain-Node process'
  for (const chunk of collectChunkClosure(entry, byFileName, true)) {
    const normalizedFileName = chunk.fileName.replaceAll('\\', '/')
    const hostModule = hostModules.get(normalizedFileName)
    if (hostModule && !isDaemonHostEntry(entryName)) {
      throw new Error(
        `[plain-node-entry-guard] "${entryName}" reaches host bootstrap module "${hostModule}" in "${normalizedFileName}".`
      )
    }
    if (cliEntries.has(entryName)) {
      const privateDaemonChunk =
        chunk.name.startsWith('node-daemon') && !SHARED_DAEMON_CHUNK_NAMES.has(chunk.name)
      if (privateDaemonChunk || isDaemonOnlyChunkFile(normalizedFileName)) {
        throw new Error(
          `[plain-node-entry-guard] CLI entry "${entryName}" reaches daemon-only chunk "${normalizedFileName}".`
        )
      }
    }
    if (MAIN_ONLY_CHUNK_RE.test(normalizedFileName)) {
      throw new Error(
        `[plain-node-entry-guard] "${entryName}" reaches Electron-main chunk "${normalizedFileName}". ` +
          `"${entryName}" runs as a ${runtime} and must stay isolated from main-startup/main-lazy chunks.`
      )
    }
    const code = chunk.code
    if (electronFreeChunkCode.get(chunk) === code) {
      continue
    }
    if (ELECTRON_REQUIRE_RE.test(code)) {
      throw new Error(
        `[plain-node-entry-guard] "${entryName}" reaches chunk "${chunk.fileName}" that ` +
          `requires electron. "${entryName}" runs as a ${runtime}, where ` +
          `require("electron") throws MODULE_NOT_FOUND and kills it at startup (the ` +
          `v1.4.129-rc.1 daemon outage). Keep electron imports out of its module graph.`
      )
    }
    electronFreeChunkCode.set(chunk, code)
  }
}

// Relocated Windows daemon copies only these packages; other bare requires cause silent fallback to an unrelocated daemon that updates kill.
const DAEMON_HOST_MIRRORED_PACKAGES = [
  '@orca/process-host',
  'node-pty',
  '@vscode/windows-process-tree'
]
const BARE_REQUIRE_RE = /require\(\s*["'`]([^"'`./][^"'`]*)["'`]\s*\)/g

function packageOfSpecifier(specifier: string): string {
  const parts = specifier.split('/')
  return specifier.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0]!
}

function assertDaemonExternalsAreMirrored(
  entry: OutputChunk,
  byFileName: Map<string, OutputChunk>
): void {
  for (const chunk of collectChunkClosure(entry, byFileName, true)) {
    for (const match of chunk.code.matchAll(BARE_REQUIRE_RE)) {
      const specifier = match[1]!
      if (specifier.startsWith('node:') || isBuiltin(specifier)) {
        continue
      }
      if (!DAEMON_HOST_MIRRORED_PACKAGES.includes(packageOfSpecifier(specifier))) {
        throw new Error(
          `[plain-node-entry-guard] "daemon-entry" reaches chunk "${chunk.fileName}" that ` +
            `requires "${specifier}", which the relocated Windows daemon-host does not mirror ` +
            `(daemon-host-manifest.ts). Keep it out of the daemon graph, or mirror it there.`
        )
      }
    }
  }
}

export function createPlainNodeEntryGuardPlugin(
  smokeTimings: SmokeTimings = DEFAULT_SMOKE_TIMINGS
): Plugin {
  const outputs: { outputDir: string; entries: string[]; hostChunks: Set<string> }[] = []

  return {
    name: 'orca-plain-node-entry-guard',
    buildStart(options: NormalizedInputOptions) {
      assertEntryNamesAreRollupInputs(options.input)
    },
    writeBundle(options: NormalizedOutputOptions, bundle: OutputBundle) {
      // Skip dev-watch smoke or every rebuild respawns daemon-entry; gate produced builds only.
      if (this.meta.watchMode) {
        return
      }
      const chunks = Object.values(bundle).filter(
        (item): item is OutputChunk => item.type === 'chunk'
      )
      const byFileName = new Map(chunks.map((chunk) => [chunk.fileName, chunk]))
      const entryByName = new Map<string, OutputChunk>()
      const hostModules = new Map<string, string>()
      for (const chunk of chunks) {
        const hostModule = chunk.moduleIds.find(isHostBootstrapModule)
        if (hostModule) {
          hostModules.set(chunk.fileName.replaceAll('\\', '/'), hostModule)
        }
        if (chunk.isEntry && chunk.name) {
          entryByName.set(chunk.name, chunk)
        }
      }

      const electronFreeChunkCode = new Map<OutputChunk, string>()
      const entries = GUARDED_ENTRY_NAMES.filter((name) => entryByName.has(name))
      for (const name of entries) {
        assertEntryIsolation(
          name,
          entryByName.get(name)!,
          byFileName,
          electronFreeChunkCode,
          hostModules
        )
      }

      const daemonEntry = entryByName.get('daemon-entry')
      if (daemonEntry) {
        assertDaemonExternalsAreMirrored(daemonEntry, byFileName)
      }

      if (options.dir) {
        outputs.push({
          outputDir: options.dir,
          entries,
          hostChunks: new Set(hostModules.keys())
        })
      }
    },
    async closeBundle() {
      // electron-vite dev builds main once without --watch, so watchMode stays false (#72649).
      if (process.env.NODE_ENV_ELECTRON_VITE === 'development') {
        outputs.length = 0
        return
      }
      for (const { outputDir, entries, hostChunks } of outputs.splice(0)) {
        const cliNames = entries.filter((name) => cliEntries.has(name))
        // Rollup's import lists omit deferred CommonJS edges like require(require.resolve(...)).
        const chunks: BuiltChunkCache = new Map()
        const violations = [
          ...auditBuiltOutMainEntries(outputDir, entries, chunks, hostChunks),
          ...auditBuiltCliOutMainEntries(outputDir, cliNames, chunks)
        ]
        if (violations.length) {
          throw new Error(`[plain-node-entry-guard] ${violations.join('\n')}`)
        }
        if (entries.includes('daemon-entry')) {
          await smokeLoadDaemonEntry(outputDir, smokeTimings)
        }
        if (cliNames.length) {
          await smokeLoadCliEntriesPreserveEnv(outputDir, cliNames, smokeTimings)
        }
      }
    }
  }
}
