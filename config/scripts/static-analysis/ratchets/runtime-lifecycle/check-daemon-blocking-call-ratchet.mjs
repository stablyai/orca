import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { countPerFileCached } from '../../clone-result-cache/cached-file-counts.mjs'
import { createGatedCallCollector } from '../../process-boundaries/gated-call-use-collector.mjs'
import {
  countPerFile,
  readTrackedSources,
  runCountRatchet
} from '../../ratchet-baseline/ratchet-baseline.mjs'
import { isTestOnlySourcePath } from '../../process-boundaries/test-only-source-path.mjs'

// The terminal daemon and orcad serve every pane from one event loop; a blocking call there freezes all of them (#34410).

const BASELINE_PATH = 'config/daemon-blocking-call-baseline.txt'
const SCAN_ROOTS = ['daemon', 'pty', 'runtime', 'bun-runtime', 'orcad'].map(
  (folder) => `src/main/${folder}`
)
const PROCESS_ADVICE = 'use runProcess or spawnProcess from @orca/process-host'
const WRITE_ADVICE = 'use an async write or a buffered stream'
const BLOCKING_CALLS = [
  {
    modules: ['child_process', 'node:child_process'],
    advice: { execFileSync: PROCESS_ADVICE, spawnSync: PROCESS_ADVICE, execSync: PROCESS_ADVICE }
  },
  { modules: ['@orca/process-host'], advice: { runProcessSync: PROCESS_ADVICE } },
  {
    modules: ['fs', 'node:fs'],
    advice: { appendFileSync: WRITE_ADVICE, writeSync: WRITE_ADVICE }
  }
]
const collector = createGatedCallCollector(BLOCKING_CALLS, 'daemon blocking-call')

function isScannedPath(rel) {
  return /\.[cm]?[jt]sx?$/.test(rel) && !rel.endsWith('.d.ts') && !isTestOnlySourcePath(rel)
}

export function countBlockingCalls(rel, source) {
  return collector.collectUses(rel, source).count
}

export function collectDaemonBlockingCallCounts(root = process.cwd(), { fresh = false } = {}) {
  const sources = readTrackedSources(root, SCAN_ROOTS, isScannedPath)
  const count = (source, rel) => countBlockingCalls(rel, source)
  if (fresh || process.env.CI || process.env.ORCA_FILE_COUNTS_CACHE === '0') {
    return countPerFile(sources, count)
  }
  return countPerFileCached(
    root,
    {
      name: 'daemon-blocking-call-counts',
      entry: import.meta.filename,
      packages: ['typescript-api']
    },
    sources,
    count
  )
}

export function main(root = process.cwd(), arg = undefined) {
  return runCountRatchet(
    {
      name: 'daemon-blocking-call',
      baselinePath: BASELINE_PATH,
      header: [
        '# Event-loop-blocking calls in the terminal daemon, PTY and orcad runtime code, per file:',
        '# execFileSync/spawnSync/execSync, runProcessSync, appendFileSync and writeSync.',
        '# This is a RATCHET: counts may only go DOWN.',
        '# Prune after removing calls: pnpm check:daemon-blocking-call-ratchet --prune'
      ],
      collect: (cwd) => collectDaemonBlockingCallCounts(cwd, { fresh: arg === '--prune' }),
      unit: 'blocking call(s)',
      fix: [
        `Child processes: ${PROCESS_ADVICE}. File writes: ${WRITE_ADVICE}.`,
        'One stalled call freezes every terminal the daemon or orcad serves.'
      ]
    },
    root,
    arg
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main(process.cwd(), process.argv[2]))
}
