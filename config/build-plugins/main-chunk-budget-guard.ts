import type { Plugin, Rollup } from 'vite'
import {
  LIGHTWEIGHT_WORKER_ENTRY_NAMES,
  MAX_PRE_WHEN_READY_CHUNKS,
  MAX_TOTAL_MAIN_CHUNKS,
  MAX_UNPACKED_MAIN_CHUNKS,
  PACKED_LAZY_CHUNK_PREFIX,
  UNPACKED_CHUNK_PREFIX,
  UNPACKED_MAIN_ENTRY_NAMES
} from './main-chunk-groups'

type NormalizedInputOptions = Rollup.NormalizedInputOptions
type OutputBundle = Rollup.OutputBundle
type OutputChunk = Rollup.OutputChunk

function collectChunkClosure(
  entry: OutputChunk,
  byFileName: Map<string, OutputChunk>,
  includeDynamic: boolean
): OutputChunk[] {
  const seen = new Set<string>()
  const result: OutputChunk[] = []
  const stack = [entry.fileName]
  while (stack.length > 0) {
    const fileName = stack.pop()!
    if (seen.has(fileName)) {
      continue
    }
    seen.add(fileName)
    const chunk = byFileName.get(fileName)
    if (!chunk) {
      continue
    }
    result.push(chunk)
    const next = includeDynamic ? [...chunk.imports, ...chunk.dynamicImports] : chunk.imports
    for (const dep of next) {
      if (!seen.has(dep)) {
        stack.push(dep)
      }
    }
  }
  return result
}

function isMainChunkFile(fileName: string): boolean {
  return fileName.startsWith('chunks/') && fileName.endsWith('.js')
}

function isUnpackedMainChunkFile(fileName: string): boolean {
  return fileName.startsWith(`chunks/${UNPACKED_CHUNK_PREFIX}`) && fileName.endsWith('.js')
}

function isPackedLazyMainChunkFile(fileName: string): boolean {
  return fileName.startsWith(`chunks/${PACKED_LAZY_CHUNK_PREFIX}`) && fileName.endsWith('.js')
}

function assertGuardedEntryNamesAreInputs(input: NormalizedInputOptions['input']): void {
  if (typeof input === 'string' || Array.isArray(input)) {
    return
  }
  const inputNames = new Set(Object.keys(input))
  const missing = [...UNPACKED_MAIN_ENTRY_NAMES, ...LIGHTWEIGHT_WORKER_ENTRY_NAMES].filter(
    (name) => !inputNames.has(name)
  )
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
  'worker-thread-child-process-entry': 128 * 1024,
  'workspace-space-scan-worker-entry': 256 * 1024,
  'worktree-stat-worker-entry': 256 * 1024,
  'port-scan-command-worker-entry': 256 * 1024,
  'warp-theme-parser-worker': 256 * 1024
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
          isPackedLazyMainChunkFile(chunk.fileName)
        )
        if (leakedLazy.length > 0) {
          throw new Error(
            `[main-chunk-budget-guard] lazy main chunk(s) entered synchronous startup closure: ` +
              `${leakedLazy.map((c) => c.fileName).join(', ')}`
          )
        }

        const allIndexChunks = collectChunkClosure(indexEntry, byFileName, true).filter((chunk) =>
          isMainChunkFile(chunk.fileName)
        )
        lazyChunks = allIndexChunks.filter((chunk) => isPackedLazyMainChunkFile(chunk.fileName))
        if (lazyChunks.length === 0) {
          throw new Error(
            `[main-chunk-budget-guard] expected deferred ${PACKED_LAZY_CHUNK_PREFIX}* chunks in ` +
              `index.js dynamic import graph, found 0`
          )
        }
      }

      if (options.minify !== 'dce-only') {
        for (const workerName of LIGHTWEIGHT_WORKER_ENTRY_NAMES) {
          const workerEntry = entryByName.get(workerName)
          if (!workerEntry) {
            continue
          }
          const budgetBytes = LIGHTWEIGHT_WORKER_CLOSURE_BUDGETS[workerName]
          const workerBytes = collectChunkClosure(workerEntry, byFileName, false).reduce(
            (sum, chunk) => sum + Buffer.byteLength(chunk.code, 'utf8'),
            0
          )
          if (workerBytes > budgetBytes) {
            throw new Error(
              `[main-chunk-budget-guard] lightweight worker "${workerName}" static closure is ` +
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
