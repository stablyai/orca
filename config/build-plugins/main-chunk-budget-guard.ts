import type { Plugin, Rollup } from 'vite'
import { assertIntegrationsChunkIsolated } from './main-chunk-integrations-guard'
import {
  assertBrowserHubInLazyBrowserChunk,
  assertBrowserHubOutOfPreWhenReady
} from './main-chunk-browser-startup-guard'
import { assertIsolatedLazyChunks } from './main-chunk-lazy-root-guard'
import {
  assertDeferredPluginAndBackendReadyIsolation,
  collectChunkClosure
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
  'worktree-stat-worker-entry': 256 * 1024,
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
  'runtime-environment-store-worker-entry': 1650 * 1024,
  'bots-db-worker-entry': 1700 * 1024,
  'foreign-sqlite-reader-entry': 1900 * 1024,
  'journal-sql-worker-entry': 1950 * 1024,
  'journal-sql-reader-entry': 1820 * 1024,
  // Own node-cli-profile-startup chunk keeps unrelated CLI startup code out (~2,170 KiB closure).
  'orca-profiles/profile-index-store': 2400 * 1024
}

const PACKED_WORKER_CLOSURE_BUDGETS: Readonly<Record<string, number>> = {
  'backend-entry': 3.5 * 1024 * 1024,
  'usage-scan-worker-entry': 5 * 1024 * 1024,
  'codex-account-copies-worker-entry': 5 * 1024 * 1024,
  'claude-conversation-fork-worker-entry': 5 * 1024 * 1024,
  'claude-profile-setup-worker-entry': 5 * 1024 * 1024
}

const JOURNAL_STATIC_FORBIDDEN_CHUNKS = new Set([
  `${UNPACKED_CHUNK_PREFIX}worker-page-parser`,
  `${UNPACKED_CHUNK_PREFIX}workers-zod-lazy`,
  `${UNPACKED_CHUNK_PREFIX}worker-zodfree`,
  `${UNPACKED_CHUNK_PREFIX}worker-shared`,
  `${UNPACKED_CHUNK_PREFIX}scanner-zodfree-shared`,
  `${UNPACKED_CHUNK_PREFIX}daemon-scanner-shared`,
  `${UNPACKED_CHUNK_PREFIX}daemon-zodfree-shared`,
  `${UNPACKED_CHUNK_PREFIX}scanner-startup`,
  `${UNPACKED_CHUNK_PREFIX}workers-zod-light-startup`,
  `${UNPACKED_CHUNK_PREFIX}cli-zod-light`,
  `${UNPACKED_CHUNK_PREFIX}workers-zod-desktop-lazy`,
  `${UNPACKED_CHUNK_PREFIX}cli-zod-shared-lazy`
])

const JOURNAL_READER_FORBIDDEN_CHUNKS = new Set([
  ...JOURNAL_STATIC_FORBIDDEN_CHUNKS,
  `${UNPACKED_CHUNK_PREFIX}workers-zod-writer`,
  `${UNPACKED_CHUNK_PREFIX}workers-zod-desktop-writer`,
  `${UNPACKED_CHUNK_PREFIX}worker-shared-journal-writer`,
  `${UNPACKED_CHUNK_PREFIX}workers-zod-light-journal-writer`,
  `${UNPACKED_CHUNK_PREFIX}cli-zod-shared-writer`
])

const JOURNAL_WRITER_FORBIDDEN_CHUNKS = new Set([
  ...JOURNAL_STATIC_FORBIDDEN_CHUNKS,
  `${UNPACKED_CHUNK_PREFIX}workers-zod-reader`,
  `${UNPACKED_CHUNK_PREFIX}workers-zod-desktop-reader`
])

const JOURNAL_READER_LATE_CLOSURE_BUDGET_BYTES = 460 * 1024

const JOURNAL_STATIC_FORBIDDEN_MODULE_PARTS = [
  '/node_modules/parse5/',
  '/src/shared/native-chat/markdown/chat-markdown-pipeline.ts',
  '/src/main/native-chat/agent-session-journal/find/journal-domain-find-texts.ts'
] as const

const JOURNAL_READER_FORBIDDEN_MODULE_PARTS = [
  ...JOURNAL_STATIC_FORBIDDEN_MODULE_PARTS,
  '/src/main/native-chat/agent-session-journal/writing/journal-sql-command.ts'
] as const

function assertJournalWorkerStaticIsolation(
  entryByName: Map<string, OutputChunk>,
  byFileName: Map<string, OutputChunk>
): void {
  // Keep HTML parser, lazy markdown/find, and unrelated worker chunks out of journal worker startup.
  for (const [entryName, forbiddenChunks, forbiddenParts] of [
    [
      'journal-sql-reader-entry',
      JOURNAL_READER_FORBIDDEN_CHUNKS,
      JOURNAL_READER_FORBIDDEN_MODULE_PARTS
    ],
    [
      'journal-sql-worker-entry',
      JOURNAL_WRITER_FORBIDDEN_CHUNKS,
      JOURNAL_STATIC_FORBIDDEN_MODULE_PARTS
    ]
  ] as const) {
    const journalEntry = entryByName.get(entryName)
    if (!journalEntry) {
      continue
    }
    for (const chunk of collectChunkClosure(journalEntry, byFileName, false)) {
      if (forbiddenChunks.has(chunk.name)) {
        throw new Error(
          `[main-chunk-budget-guard] "${entryName}" statically reaches forbidden chunk ` +
            `"${chunk.fileName}". Keep unrelated and opposite-role chunks out of journal worker startup ` +
            `(see classifyMainBuildModule in config/build-plugins/main-chunk-classification.ts).`
        )
      }
      for (const moduleId of Object.keys(chunk.modules)) {
        const normalized = moduleId.replaceAll('\\', '/')
        const hit = forbiddenParts.find((part) => normalized.includes(part))
        if (hit) {
          throw new Error(
            `[main-chunk-budget-guard] "${entryName}" statically contains forbidden module ` +
              `"${hit}" via "${chunk.fileName}" (${normalized}). ` +
              `See classifyMainBuildModule in config/build-plugins/main-chunk-classification.ts.`
          )
        }
      }
    }
  }
}

function assertJournalReaderLateClosureBudget(
  entryByName: Map<string, OutputChunk>,
  byFileName: Map<string, OutputChunk>
): void {
  const journalReaderEntry = entryByName.get('journal-sql-reader-entry')
  if (!journalReaderEntry) {
    return
  }
  const staticFiles = new Set(
    collectChunkClosure(journalReaderEntry, byFileName, false).map((chunk) => chunk.fileName)
  )
  const lateChunks = collectChunkClosure(journalReaderEntry, byFileName, true).filter(
    (chunk) => !staticFiles.has(chunk.fileName)
  )
  const lateBytes = lateChunks.reduce(
    (sum, chunk) => sum + Buffer.byteLength(chunk.code, 'utf8'),
    0
  )
  if (lateBytes > JOURNAL_READER_LATE_CLOSURE_BUDGET_BYTES) {
    throw new Error(
      `[main-chunk-budget-guard] worker "journal-sql-reader-entry" late closure is ` +
        `${lateBytes} bytes (budget ${JOURNAL_READER_LATE_CLOSURE_BUDGET_BYTES}): ` +
        `${lateChunks.map((c) => c.fileName).join(', ')}. ` +
        `See classifyMainBuildModule in config/build-plugins/main-chunk-classification.ts.`
    )
  }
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
      assertDeferredPluginAndBackendReadyIsolation(
        allMainChunks,
        byFileName,
        (id) => this.getModuleInfo(id),
        guardedEntries
      )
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

      assertJournalWorkerStaticIsolation(entryByName, byFileName)

      if (options.minify !== 'dce-only') {
        assertJournalReaderLateClosureBudget(entryByName, byFileName)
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
          const workerBytes = collectChunkClosure(workerEntry, byFileName, false).reduce(
            (sum, chunk) => sum + Buffer.byteLength(chunk.code, 'utf8'),
            0
          )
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
