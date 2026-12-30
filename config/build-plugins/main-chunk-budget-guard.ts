import type { Plugin, Rollup } from 'vite'
import { assertIntegrationsChunkIsolated } from './main-chunk-integrations-guard'
import {
  assertBrowserHubInLazyBrowserChunk,
  assertBrowserHubOutOfPreWhenReady
} from './main-chunk-browser-startup-guard'
import { assertIsolatedLazyChunks } from './main-chunk-lazy-root-guard'
import {
  assertDeferredPluginAndBackendReadyIsolation,
  collectChunkClosure,
  describeImport,
  describeStartupImports
} from './main-chunk-isolation-guard'
import {
  LIGHTWEIGHT_WORKER_ENTRY_NAMES,
  MAX_PRE_WHEN_READY_CHUNKS,
  MAX_TOTAL_MAIN_CHUNKS,
  MAX_UNPACKED_MAIN_CHUNKS,
  PACKED_BACKEND_LAZY_CHUNK_PREFIX,
  PACKED_LAZY_CHUNK_PREFIX,
  SESSION_SCANNER_WORKER_ENTRY_NAMES,
  UNPACKED_CHUNK_PREFIX,
  UNPACKED_MAIN_ENTRY_NAMES,
  WATCHDOG_WORKER_ENTRY_NAMES,
  ZOD_FREE_WORKER_ENTRY_NAMES,
  ZOD_ISOLATED_WORKER_ENTRY_NAMES,
  ZOD_LIGHT_WORKER_ENTRY_NAMES
} from './main-chunk-groups'

type NormalizedInputOptions = Rollup.NormalizedInputOptions
type OutputBundle = Rollup.OutputBundle
type OutputChunk = Rollup.OutputChunk

function isMainChunkFile(fileName: string): boolean {
  return fileName.startsWith('chunks/') && fileName.endsWith('.js')
}

function isUnpackedMainChunkFile(fileName: string): boolean {
  return fileName.startsWith(`chunks/${UNPACKED_CHUNK_PREFIX}`) && fileName.endsWith('.js')
}

function isMainLazyChunkFile(fileName: string): boolean {
  return fileName.startsWith(`chunks/${PACKED_LAZY_CHUNK_PREFIX}`) && fileName.endsWith('.js')
}

function isAnyPackedLazyChunkFile(fileName: string): boolean {
  return (
    isMainLazyChunkFile(fileName) ||
    (fileName.startsWith(`chunks/${PACKED_BACKEND_LAZY_CHUNK_PREFIX}`) && fileName.endsWith('.js'))
  )
}

function assertGuardedEntryNamesAreInputs(input: NormalizedInputOptions['input']): void {
  if (typeof input === 'string' || Array.isArray(input)) {
    return
  }
  const inputNames = new Set(Object.keys(input))
  const missing = [
    ...UNPACKED_MAIN_ENTRY_NAMES,
    ...LIGHTWEIGHT_WORKER_ENTRY_NAMES,
    ...WATCHDOG_WORKER_ENTRY_NAMES,
    ...SESSION_SCANNER_WORKER_ENTRY_NAMES,
    ...ZOD_FREE_WORKER_ENTRY_NAMES,
    ...ZOD_LIGHT_WORKER_ENTRY_NAMES,
    ...ZOD_ISOLATED_WORKER_ENTRY_NAMES,
    ...Object.keys(PACKED_WORKER_CLOSURE_BUDGETS)
  ].filter((name) => !inputNames.has(name))
  if (missing.length > 0) {
    throw new Error(
      `[main-chunk-budget-guard] guarded entry ${missing.map((n) => `"${n}"`).join(', ')} ` +
        `is no longer a Rollup input. Update main-chunk-groups.ts / CLI_MAIN_ENTRY_NAMES.`
    )
  }
}

const LIGHTWEIGHT_WORKER_CLOSURE_BUDGETS: Readonly<
  Record<(typeof LIGHTWEIGHT_WORKER_ENTRY_NAMES)[number], number>
> = {
  'command-path-directory-worker-entry': 64 * 1024,
  'daemon/endpoint/publication/daemon-socket-endpoint-path': 64 * 1024,
  'backend/node-service-environment': 64 * 1024,
  'worker-threads/worker-send-ledger': 64 * 1024,
  'worker-threads/worker-thread-entry-path': 64 * 1024,
  'worker-threads/worker-thread-spawn': 64 * 1024,
  'utility-worker-host-entry': 64 * 1024,
  'worker-thread-child-process-entry': 128 * 1024,
  'workspace-space-scan-worker-entry': 264 * 1024,
  'page-metadata-worker-entry': 256 * 1024,
  'port-scan-command-worker-entry': 256 * 1024,
  'browser-extension-manifest-worker-entry': 256 * 1024,
  'cdp-screenshot-stitch-worker-entry': 256 * 1024
}

const WATCHDOG_WORKER_CLOSURE_BUDGETS: Readonly<
  Record<(typeof WATCHDOG_WORKER_ENTRY_NAMES)[number], number>
> = {
  'main-thread-hang-watchdog-entry': 96 * 1024
}

const SESSION_SCANNER_CLOSURE_BUDGETS: Readonly<
  Record<
    | (typeof SESSION_SCANNER_WORKER_ENTRY_NAMES)[number]
    | (typeof ZOD_FREE_WORKER_ENTRY_NAMES)[number],
    number
  >
> = {
  'session-scanner-service-entry': 1024 * 1024,
  'session-search-worker-entry': 1024 * 1024,
  'imessage-worker-entry': 1024 * 1024,
  'agent-identity-worker-entry': 1024 * 1024,
  'orchestration-reader-entry': 1024 * 1024,
  'worktree-catalog-worker-entry': 1024 * 1024,
  // Carries the shared packed-worker-zodfree bucket, which grew ~15 KB with the GitHub cache writer
  // (#60825: 2.86 s of sync SQLite off main), then past 1040 KB with multi-window ownership code;
  // splitting that bucket per consumer is the real lever.
  'profile-state-writer-worker-entry': 1048 * 1024,
  // Shares the packed-worker-zodfree bucket that multi-window ownership code grew by ~1 KB.
  'codex-project-trust-worker-entry': 1032 * 1024,
  'codex-history-disk-usage-worker-entry': 1024 * 1024,
  'codex-rollout-history-references-worker-entry': 1024 * 1024,
  'computer-sidecar': 1024 * 1024,
  'github-cache-writer-worker-entry': 1024 * 1024,
  'parcel-watcher-process-entry': 1024 * 1024,
  'wsl-transcript-fs-process-entry': 1024 * 1024,
  // Own packed-worker-stt bucket (~38 KB closure); keep it off the shared zod-free bucket.
  'stt-worker': 128 * 1024,
  'speech-migration-worker-entry': 128 * 1024,
  'warp-theme-parser-worker': 512 * 1024
}

const ZOD_ISOLATED_CLOSURE_BUDGETS: Readonly<
  Record<
    | (typeof ZOD_LIGHT_WORKER_ENTRY_NAMES)[number]
    | (typeof ZOD_ISOLATED_WORKER_ENTRY_NAMES)[number]
    | 'orca-profiles/profile-index-store',
    number
  >
> = {
  // About 180 KB of room each: less than node-worker-zodfree, so an import that brings that chunk back fails.
  'runtime-environment-store-worker-entry': 1250 * 1024,
  'bots-db-worker-entry': 1350 * 1024,
  'foreign-sqlite-reader-entry': 1600 * 1024,
  'journal-sql-worker-entry': 2650 * 1024,
  'journal-sql-reader-entry': 2600 * 1024,
  // Own node-cli-profile-startup chunk keeps unrelated CLI startup code out (~2,170 KiB closure).
  'orca-profiles/profile-index-store': 2400 * 1024
}

const BACKEND_MAIN_STARTUP_BUDGET = 8_500_000
const BACKEND_BROWSER_STARTUP_BUDGET = 10_250_000
const CORE_STARTUP_GROUPS = [
  'packed-backend-runtime',
  'packed-backend-core-startup',
  'packed-backend-first-chat'
]
const MAIN_STARTUP_GROUPS = [
  'main-lazy-backend-ready',
  'packed-backend-ready',
  'main-lazy-backend-after-paint',
  'packed-backend-after-paint'
]
const CORE_STARTUP_HINT =
  'Defer the import with import() until first use or add the required helper to BACKEND_CORE_STARTUP_ROOT_SUFFIXES in main-chunk-classification-rules.ts.'

// The host opens the chat journal and bot services before ready. Restoring tabs starts the rest.
const CORE_STARTUP_CHUNKS = [
  'electron-backend-entry',
  ...CORE_STARTUP_GROUPS,
  'packed-backend-lazy-chat-startup',
  'packed-backend-lazy-bots',
  'packed-backend-lazy-terminal-rpc',
  'packed-backend-plugin-startup',
  'packed-backend-lazy-plugin-catalog',
  'packed-backend-lazy-agent-cli-update'
]

function assertCoreStartupIsolated(
  chunks: OutputChunk[],
  byFileName: Map<string, OutputChunk>,
  getModuleInfo: (id: string) => Rollup.ModuleInfo | null
): void {
  for (const name of CORE_STARTUP_CHUNKS) {
    const root = chunks.find((chunk) => chunk.name === name)
    if (!root) {
      throw new Error(
        `[main-chunk-budget-guard] missing core startup chunk "${name}". Check its imports in main-chunk-classification-rules.ts or update CORE_STARTUP_CHUNKS after a rename.`
      )
    }
    for (const dep of collectChunkClosure(root, byFileName, false)) {
      if (
        dep.name === 'packed-workers-pdf' ||
        /^packed-backend-lazy-(misc|workspace|remote|vault-usage|wsl-ipc)$/.test(dep.name)
      ) {
        throw new Error(
          `[main-chunk-budget-guard] Core startup statically imports ${describeImport(root, dep, byFileName, getModuleInfo)} before first use. ${CORE_STARTUP_HINT}`
        )
      }
    }
  }
}

const PACKED_WORKER_CLOSURE_BUDGETS: Readonly<Record<string, number>> = {
  'backend-entry': 3.5 * 1024 * 1024,
  'usage-scan-worker-entry': 5 * 1024 * 1024,
  'codex-account-copies-worker-entry': 5 * 1024 * 1024,
  'claude-conversation-fork-worker-entry': 5 * 1024 * 1024,
  'claude-profile-setup-worker-entry': 5 * 1024 * 1024
}

function closureBytes(chunks: Iterable<OutputChunk>): number {
  let bytes = 0
  for (const chunk of chunks) {
    bytes += Buffer.byteLength(chunk.code, 'utf8')
  }
  return bytes
}

function assertStartupGroupBudget(
  startup: Iterable<OutputChunk>,
  names: string[],
  budget: number,
  getModuleInfo: (id: string) => Rollup.ModuleInfo | null,
  hint: string
): void {
  const groups = [...startup].filter((chunk) => names.includes(chunk.name))
  const bytes = closureBytes(groups)
  if (bytes <= budget) {
    return
  }
  const files = groups.map((chunk) => chunk.fileName).join(', ')
  const modules = new Map(groups.flatMap((chunk) => Object.entries(chunk.modules)))
  const imports: string[] = []
  for (const [id] of [...modules].sort((a, b) => b[1].renderedLength - a[1].renderedLength)) {
    const caller = getModuleInfo(id)?.importers.find((parent) => modules.has(parent))
    if (caller) {
      imports.push(`${caller.split('/src/').pop()} imports ${id.split('/src/').pop()}`)
      if (imports.length === 3) {
        break
      }
    }
  }
  throw new Error(
    `[main-chunk-budget-guard] ${files} total ${bytes} bytes (budget ${budget}). Largest static imports: ${imports.join(', ')}. ${hint}`
  )
}

/**
 * Enforces coarse main chunking and ASAR packing boundaries on every production main build:
 * - Unpacked plain-Node/CLI/daemon entries may only reach `chunks/node-*.js` chunks.
 * - Unpacked chunk count, pre-whenReady static chunk count, and total chunk count stay within budget.
 * - Deferred `chunks/main-lazy-*.js` chunks stay out of `index.js`'s synchronous startup closure.
 * - Short-lived lightweight workers stay small instead of pulling in large CLI/daemon chunks
 *   (byte budgets are sized for minified output, so unminified `'dce-only'` builds skip them).
 */
export function createMainChunkBudgetGuardPlugin(): Plugin {
  return {
    name: 'orca-main-chunk-budget-guard',
    buildStart(options: NormalizedInputOptions) {
      assertGuardedEntryNamesAreInputs(options.input)
    },
    generateBundle(options, bundle: OutputBundle) {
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

      const allMainChunks = chunks.filter((chunk) => isMainChunkFile(chunk.fileName))
      const unpackedChunks = allMainChunks.filter((chunk) =>
        isUnpackedMainChunkFile(chunk.fileName)
      )

      // Every chunk reachable from an unpacked entry must carry the `node-` prefix so asarUnpack covers it.
      for (const entryName of UNPACKED_MAIN_ENTRY_NAMES) {
        const entry = entryByName.get(entryName)
        if (!entry) {
          continue
        }
        for (const reachable of collectChunkClosure(entry, byFileName, true)) {
          if (isMainChunkFile(reachable.fileName) && !isUnpackedMainChunkFile(reachable.fileName)) {
            throw new Error(
              `[main-chunk-budget-guard] unpacked entry "${entryName}" reaches packed-only chunk ` +
                `"${reachable.fileName}". Unpacked plain-Node/CLI entries cannot read inside app.asar.`
            )
          }
        }
      }

      if (unpackedChunks.length > MAX_UNPACKED_MAIN_CHUNKS) {
        throw new Error(
          `[main-chunk-budget-guard] unpacked main chunk count ${unpackedChunks.length} exceeds ` +
            `budget ${MAX_UNPACKED_MAIN_CHUNKS}: ${unpackedChunks.map((c) => c.fileName).join(', ')}`
        )
      }

      if (allMainChunks.length > MAX_TOTAL_MAIN_CHUNKS) {
        throw new Error(
          `[main-chunk-budget-guard] total main chunk count ${allMainChunks.length} exceeds ` +
            `budget ${MAX_TOTAL_MAIN_CHUNKS}`
        )
      }

      const guardedEntries = ['index', 'backend-entry']
        .map((name) => entryByName.get(name))
        .filter((entry): entry is OutputChunk => entry !== undefined)
      const { backendStartup, browserStartup } = assertDeferredPluginAndBackendReadyIsolation(
        allMainChunks,
        byFileName,
        (id) => this.getModuleInfo(id),
        guardedEntries
      )
      assertCoreStartupIsolated(chunks, byFileName, (id) => this.getModuleInfo(id))
      assertIsolatedLazyChunks(allMainChunks, byFileName)
      assertIntegrationsChunkIsolated(allMainChunks, byFileName)
      assertBrowserHubInLazyBrowserChunk(byFileName)

      const backendEntry = entryByName.get('backend-entry')
      if (backendEntry) {
        const leakedBackendLazy = collectChunkClosure(backendEntry, byFileName, false).filter(
          (chunk) => isAnyPackedLazyChunkFile(chunk.fileName)
        )
        if (leakedBackendLazy.length > 0) {
          throw new Error(
            `[main-chunk-budget-guard] lazy chunk(s) entered backend-entry synchronous startup closure: ` +
              `${leakedBackendLazy.map((c) => c.fileName).join(', ')}`
          )
        }
      }

      const indexEntry = entryByName.get('index')
      let preWhenReadyChunks: OutputChunk[] = []
      let lazyChunks: OutputChunk[] = []
      if (indexEntry) {
        preWhenReadyChunks = collectChunkClosure(indexEntry, byFileName, false).filter((chunk) =>
          isMainChunkFile(chunk.fileName)
        )
        if (preWhenReadyChunks.length > MAX_PRE_WHEN_READY_CHUNKS) {
          throw new Error(
            `[main-chunk-budget-guard] pre-whenReady main chunk count ${preWhenReadyChunks.length} ` +
              `exceeds budget ${MAX_PRE_WHEN_READY_CHUNKS}: ` +
              `${preWhenReadyChunks.map((c) => c.fileName).join(', ')}`
          )
        }

        const leakedLazy = preWhenReadyChunks.filter((chunk) =>
          isAnyPackedLazyChunkFile(chunk.fileName)
        )
        if (leakedLazy.length > 0) {
          throw new Error(
            `[main-chunk-budget-guard] lazy main chunk(s) entered synchronous startup closure: ` +
              `${leakedLazy.map((c) => c.fileName).join(', ')}`
          )
        }

        assertBrowserHubOutOfPreWhenReady(preWhenReadyChunks)

        const allIndexChunks = collectChunkClosure(indexEntry, byFileName, true).filter((chunk) =>
          isMainChunkFile(chunk.fileName)
        )
        lazyChunks = allIndexChunks.filter((chunk) => isMainLazyChunkFile(chunk.fileName))
        if (lazyChunks.length === 0) {
          throw new Error(
            `[main-chunk-budget-guard] expected deferred ${PACKED_LAZY_CHUNK_PREFIX}* chunks in ` +
              `index.js dynamic import graph, found 0`
          )
        }
      }

      // Isolated Zod-free workers must stay Zod-free to avoid ~12-20 MB V8/RSS bloat per isolate.
      for (const scannerEntryName of [
        ...LIGHTWEIGHT_WORKER_ENTRY_NAMES,
        ...WATCHDOG_WORKER_ENTRY_NAMES,
        ...SESSION_SCANNER_WORKER_ENTRY_NAMES,
        ...ZOD_FREE_WORKER_ENTRY_NAMES
      ]) {
        const scannerEntry = entryByName.get(scannerEntryName)
        if (!scannerEntry) {
          continue
        }
        for (const chunk of collectChunkClosure(scannerEntry, byFileName, true)) {
          const zodModule = Object.keys(chunk.modules).find((id) =>
            id.replaceAll('\\', '/').includes('/node_modules/zod/')
          )
          if (zodModule) {
            throw new Error(
              `[main-chunk-budget-guard] "${scannerEntryName}" reaches Zod via "${chunk.fileName}" ` +
                `(${zodModule}). Keep isolated Zod-free worker graphs free of Zod.`
            )
          }
        }
      }

      if (options.minify !== 'dce-only') {
        const startupBytes = closureBytes(backendStartup)
        const withBrowser = new Set([...backendStartup, ...browserStartup])
        const browserBytes = closureBytes(withBrowser)
        if (
          startupBytes > BACKEND_MAIN_STARTUP_BUDGET ||
          browserBytes > BACKEND_BROWSER_STARTUP_BUDGET
        ) {
          const imports = describeStartupImports(withBrowser, (id) => this.getModuleInfo(id))
          throw new Error(
            `[main-chunk-budget-guard] backend-mode main startup is ${startupBytes} bytes (budget ${BACKEND_MAIN_STARTUP_BUDGET}), ` +
              `with browser ${browserBytes} bytes (budget ${BACKEND_BROWSER_STARTUP_BUDGET}). ${imports}` +
              ' Check new static imports from startup or the browser. Defer them with import() or update the roots in main-chunk-classification-rules.ts.'
          )
        }
        assertStartupGroupBudget(
          chunks,
          CORE_STARTUP_GROUPS,
          1_500_000,
          (id) => this.getModuleInfo(id),
          CORE_STARTUP_HINT
        )
        assertStartupGroupBudget(
          backendStartup,
          MAIN_STARTUP_GROUPS,
          3_600_000,
          (id) => this.getModuleInfo(id),
          'Defer the import with import() until first use or update BACKEND_READY_BOOT_ROOT_SUFFIXES or BACKEND_AFTER_PAINT_ROOT_SUFFIXES in main-chunk-classification-rules.ts.'
        )
        for (const [workerName, budgetBytes] of [
          ...Object.entries(LIGHTWEIGHT_WORKER_CLOSURE_BUDGETS),
          ...Object.entries(WATCHDOG_WORKER_CLOSURE_BUDGETS),
          ...Object.entries(SESSION_SCANNER_CLOSURE_BUDGETS),
          ...Object.entries(ZOD_ISOLATED_CLOSURE_BUDGETS),
          ...Object.entries(PACKED_WORKER_CLOSURE_BUDGETS)
        ]) {
          const workerEntry = entryByName.get(workerName)
          if (!workerEntry) {
            continue
          }
          const workerBytes = closureBytes(collectChunkClosure(workerEntry, byFileName, false))
          if (workerBytes > budgetBytes) {
            throw new Error(
              `[main-chunk-budget-guard] worker "${workerName}" static closure is ` +
                `${workerBytes} bytes (budget ${budgetBytes})`
            )
          }
        }
      }

      console.log(
        `[main-chunk-budget-guard] OK — total=${allMainChunks.length}, unpacked=${unpackedChunks.length}, ` +
          `pre-whenReady=${preWhenReadyChunks.length}, lazy=${lazyChunks.length}`
      )
    }
  }
}
