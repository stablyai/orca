import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { createGatedCallCollector } from '../../process-boundaries/gated-call-use-collector.mjs'
import {
  eventLoopSourceFacts,
  eventLoopSourceText
} from '../../process-boundaries/event-loop-source-facts.mjs'
import { isMainBlockingSource } from '../../process-boundaries/main-blocking-source-paths.mjs'
import { runCountRatchet } from '../../ratchet-baseline/ratchet-baseline.mjs'
import { readEventLoopSources } from '../../process-boundaries/main-blocking-import-graph.mjs'

export const OFF_MAIN_ADVICE =
  'Move CPU or SQL work to a worker, utility process or the backend; async is right only for real I/O waits. Use asynchronous requests and replies for IPC.'
const advice = (names) => Object.fromEntries(names.map((name) => [name, OFF_MAIN_ADVICE]))
const collectors = new Map([
  [
    'compression',
    createGatedCallCollector(
      [
        {
          modules: ['node:zlib', 'zlib'],
          exportPattern: /Sync$/,
          defaultAdvice: OFF_MAIN_ADVICE,
          advice: advice([
            'gzipSync',
            'gunzipSync',
            'deflateSync',
            'inflateSync',
            'deflateRawSync',
            'inflateRawSync',
            'unzipSync',
            'brotliCompressSync',
            'brotliDecompressSync',
            'zstdCompressSync',
            'zstdDecompressSync'
          ])
        }
      ],
      'main compression'
    )
  ],
  [
    'crypto',
    createGatedCallCollector(
      [{ modules: ['node:crypto', 'crypto'], advice: advice(['pbkdf2Sync', 'scryptSync']) }],
      'main crypto'
    )
  ],
  [
    'atomics',
    createGatedCallCollector(
      [{ modules: [], globals: ['Atomics'], advice: advice(['wait']) }],
      'main Atomics'
    )
  ]
])

// Lists that hold allowed exceptions rather than work to do.
const ALLOWED_BECAUSE = {
  atomics:
    '# Each row is a short pause between tries in synchronous start-up, file-write or file-delete code.',
  compression:
    '# Each row packs or unpacks one icon, SSH script or message frame in a synchronous function.'
}

export function countBlockingApis(sources) {
  const counts = new Map(
    ['compression', 'crypto', 'atomics', 'sqlite', 'ipc'].map((name) => [name, new Map()])
  )
  for (const [file, contents] of sources) {
    if (!isMainBlockingSource(file)) {
      continue
    }
    const text = eventLoopSourceText(sources, file)
    for (const [category, collector] of collectors) {
      if (collector.couldMatch(file, contents, text)) {
        const { count } = collector.countUses(file, eventLoopSourceFacts(sources, file).uses)
        if (count) {
          counts.get(category).set(file, count)
        }
      }
    }
    if (text.mayCallSqlite) {
      const sql = eventLoopSourceFacts(sources, file).sqliteCallSites.length
      if (sql) {
        counts.get('sqlite').set(file, sql)
      }
    }
    if (/sendSync|returnValue/.test(text.text)) {
      const { sendSyncCalls, returnValueWrites } = eventLoopSourceFacts(sources, file).ipc
      const inScope = (...roots) => roots.some((root) => file.startsWith(`src/${root}/`))
      const ipc =
        (inScope('preload', 'shared') ? sendSyncCalls : 0) +
        (inScope('main', 'shared') ? returnValueWrites : 0)
      if (ipc) {
        counts.get('ipc').set(file, ipc)
      }
    }
  }
  return counts
}

export async function main(root = process.cwd(), arg = undefined, sources = undefined) {
  const counts = countBlockingApis(sources ?? (await readEventLoopSources(root)))
  return checkMainBlockingApi(root, arg, counts)
}

export function checkMainBlockingApi(root, arg, counts) {
  let status = 0
  for (const [category, current] of counts) {
    const result = runCountRatchet(
      {
        name: `main-blocking-${category}`,
        baselinePath: `config/main-blocking-${category}-baseline.txt`,
        header: [
          `# Legacy synchronous ${category} uses per file; counts may only go DOWN.`,
          '# Worker/utility entries and modules only they import are exempt; anything event-loop code imports stays guarded.',
          ...(ALLOWED_BECAUSE[category] ? [ALLOWED_BECAUSE[category]] : [])
        ],
        collect: () => current,
        pruneCommand:
          'node config/scripts/static-analysis/ratchets/runtime-lifecycle/check-main-blocking-api-ratchet.mjs --prune',
        unit: `blocking ${category} use(s)`,
        fix: [OFF_MAIN_ADVICE]
      },
      root,
      arg
    )
    status ||= result
  }
  return status
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  process.exitCode = await main(process.cwd(), process.argv[2])
}
