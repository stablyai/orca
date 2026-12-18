import { WORKER_THREAD_ENTRY_NAMES } from './worker-thread-entry-names'
import { isBuiltin } from 'node:module'
import type { Plugin, Rollup } from 'vite'
import {
  auditBuiltCliOutMainEntries,
  auditBuiltOutMainEntries,
  type BuiltChunkCache,
  ELECTRON_REQUIRE_RE,
  isDaemonOnlyChunkFile,
  MAIN_ONLY_CHUNK_RE,
  SHARED_DAEMON_CHUNK_NAMES
} from './built-main-entry-isolation'
import { CLI_MAIN_ENTRY_NAMES } from './cli-main-entry-names'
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

type EntryRuntime = 'plain-Node process' | 'worker thread'

const ELECTRON_MAIN_ENTRY_NAMES = new Set(['index'])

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

function collectReachableChunks(
  entry: OutputChunk,
  byFileName: Map<string, OutputChunk>
): OutputChunk[] {
  const seen = new Set<string>()
  const reachable: OutputChunk[] = []
  const stack = [entry.fileName]
  while (stack.length > 0) {
    const fileName = stack.pop()
    if (!fileName || seen.has(fileName)) {
      continue
    }
    seen.add(fileName)
    const chunk = byFileName.get(fileName)
    if (!chunk) {
      continue
    }
    reachable.push(chunk)
    for (const imported of [...chunk.imports, ...chunk.dynamicImports]) {
      stack.push(imported)
    }
  }
  return reachable
}

function assertNoElectronRequire(
  entryName: string,
  entry: OutputChunk,
  byFileName: Map<string, OutputChunk>,
  electronFreeChunkCode: Map<OutputChunk, string>,
  runtime: EntryRuntime = 'plain-Node process'
): void {
  for (const chunk of collectReachableChunks(entry, byFileName)) {
    const normalizedFileName = chunk.fileName.replaceAll('\\', '/')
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

function assertCliEntryAvoidsDaemonOnlyChunks(
  entryName: string,
  entry: OutputChunk,
  byFileName: Map<string, OutputChunk>
): void {
  for (const chunk of collectReachableChunks(entry, byFileName)) {
    const normalizedFileName = chunk.fileName.replaceAll('\\', '/')
    const isDaemonOnlyName =
      chunk.name.startsWith('node-daemon') && !SHARED_DAEMON_CHUNK_NAMES.has(chunk.name)
    if (isDaemonOnlyName || isDaemonOnlyChunkFile(normalizedFileName)) {
      throw new Error(
        `[plain-node-entry-guard] CLI entry "${entryName}" reaches daemon-only chunk ` +
          `"${normalizedFileName}". Keep CLI entries isolated from daemon-only chunks (#71704).`
      )
    }
  }
}

function assertDaemonExternalsAreMirrored(
  entry: OutputChunk,
  byFileName: Map<string, OutputChunk>
): void {
  for (const chunk of collectReachableChunks(entry, byFileName)) {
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
  const outputs: { outputDir: string; entries: string[]; cliEntries: string[] }[] = []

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
      for (const chunk of chunks) {
        if (chunk.isEntry && chunk.name) {
          entryByName.set(chunk.name, chunk)
        }
      }

      const electronFreeChunkCode = new Map<OutputChunk, string>()
      for (const entryName of PLAIN_NODE_ENTRY_NAMES) {
        const entry = entryByName.get(entryName)
        if (entry) {
          assertNoElectronRequire(
            entryName,
            entry,
            byFileName,
            electronFreeChunkCode,
            'plain-Node process'
          )
        }
      }

      for (const entryName of WORKER_THREAD_ENTRY_NAMES) {
        const entry = entryByName.get(entryName)
        if (entry) {
          assertNoElectronRequire(
            entryName,
            entry,
            byFileName,
            electronFreeChunkCode,
            'worker thread'
          )
        }
      }

      const cliEntriesPresent: string[] = []
      for (const entryName of CLI_MAIN_ENTRY_NAMES) {
        const entry = entryByName.get(entryName)
        if (entry) {
          assertCliEntryAvoidsDaemonOnlyChunks(entryName, entry, byFileName)
          cliEntriesPresent.push(entryName)
        }
      }

      const daemonEntry = entryByName.get('daemon-entry')
      if (daemonEntry) {
        assertDaemonExternalsAreMirrored(daemonEntry, byFileName)
      }

      if (options.dir) {
        outputs.push({
          outputDir: options.dir,
          entries: GUARDED_ENTRY_NAMES.filter((name) => entryByName.has(name)),
          cliEntries: cliEntriesPresent
        })
      }
    },
    async closeBundle() {
      for (const { outputDir, entries, cliEntries } of outputs.splice(0)) {
        // Rollup's import lists omit deferred CommonJS edges like require(require.resolve(...)).
        const chunks: BuiltChunkCache = new Map()
        const violations = [
          ...auditBuiltOutMainEntries(outputDir, entries, chunks),
          ...auditBuiltCliOutMainEntries(outputDir, cliEntries, chunks)
        ]
        if (violations.length) {
          throw new Error(`[plain-node-entry-guard] ${violations.join('\n')}`)
        }
        if (entries.includes('daemon-entry')) {
          await smokeLoadDaemonEntry(outputDir, smokeTimings)
        }
        if (cliEntries.length) {
          await smokeLoadCliEntriesPreserveEnv(outputDir, cliEntries, smokeTimings)
        }
      }
    }
  }
}
