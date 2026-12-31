import { hash } from 'node:crypto'
import { existsSync, globSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { analysisSignature } from '../clone-result-cache/analysis-signature.mjs'
import { openCloneResultCache } from '../clone-result-cache/clone-result-cache.mjs'
import {
  diffCounts,
  parseCountBaseline,
  pruneCountBaseline,
  readTrackedSourcesMatching,
  totalCount,
  trackedSourceEntries
} from '../ratchet-baseline/ratchet-baseline.mjs'
import { describeSourceText } from './event-loop-source-text.mjs'
import { createGatedCallCollector } from './gated-call-use-collector.mjs'
import { isMainBlockingSource } from './main-blocking-source-paths.mjs'
import { isTestOnlySourcePath } from './test-only-source-path.mjs'

// Synchronous launches freeze all Electron windows; Windows antivirus magnifies the delay. Count launch APIs and synchronous wrappers per file.

const ROOT = path.resolve(import.meta.dirname, '../../..', '..')
const BASELINE_PATH = 'config/main-sync-spawn-baseline.txt'
const SCAN_DIRECTORIES = ['src/main', 'src/shared', 'src/preload']
const PROCESS_ADVICE = 'use runProcess or spawnProcess from @orca/process-host'
const SECURE_ADVICE = `rewrites a DACL on the calling thread, and a directory rewrite blocks on its whole subtree; use restrictWindowsDirectory for a directory, or raise this file's count in ${BASELINE_PATH} (or add a row)`
// Include package/repo re-exporters so moving an import cannot bypass the gate.
const GATED_FAMILIES = [
  {
    modules: ['child_process', 'node:child_process'],
    exportPattern: /Sync$/,
    defaultAdvice: PROCESS_ADVICE,
    advice: { execFileSync: PROCESS_ADVICE, spawnSync: PROCESS_ADVICE, execSync: PROCESS_ADVICE }
  },
  { modules: ['@orca/process-host'], advice: { runProcessSync: PROCESS_ADVICE } },
  {
    modules: ['@orca/process-host/native-process-spawn'],
    advice: { execNativeFileSync: PROCESS_ADVICE, spawnNativeProcessSync: PROCESS_ADVICE }
  },
  {
    modules: ['src/shared/secure-storage/secure-path-windows-acl'],
    advice: { restrictWindowsPathSync: SECURE_ADVICE }
  },
  {
    modules: ['src/main/git/command-runner/git-exec-file'],
    advice: { gitExecFileSync: 'use gitExecFileAsync' }
  },
  {
    modules: ['src/main/wsl/discovery/distro-catalog'],
    advice: {
      getWslHome: 'use getWslHomeAsync',
      listWslDistros: 'use listWslDistrosAsync'
    }
  },
  {
    modules: ['src/main/wsl/filesystem/unc-path-access'],
    advice: {
      wslUncDirectoryExists: 'use wslUncDirectoryExistsAsync'
    }
  },
  {
    modules: ['src/main/wsl/discovery/wsl-availability'],
    advice: { isWslAvailable: 'use isWslAvailableAsync' }
  },
  {
    modules: ['src/main/windows/windows-directory-acl'],
    advice: { grantDirAcl: 'use grantDirAclAsync' }
  }
]
const collector = createGatedCallCollector(GATED_FAMILIES, 'sync-spawn')
const SOURCE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs']
const GATED_LOCAL_MODULE_KEYS = new Set(
  GATED_FAMILIES.flatMap((family) => family.modules).filter((module) => module.startsWith('src/'))
)
// Every non-local file that imports a gated module names its basename or escapes it with `\`.
const CANDIDATE_NEEDLES = [
  '\\',
  ...new Set(
    GATED_FAMILIES.flatMap((family) =>
      family.modules.map((module) => path.posix.basename(module.replace(/^node:/, '')))
    )
  )
]
const CANDIDATE_PATTERN = new RegExp(
  CANDIDATE_NEEDLES.map((needle) => needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
)
const BASELINE_HEADER = [
  '# Synchronous child-process launches in production src/main and src/shared, per file: uses of',
  '# execFileSync/spawnSync/execSync, runProcessSync and the repo sync wrappers listed in',
  '# config/scripts/static-analysis/process-boundaries/check-main-sync-spawn-ratchet.mjs (synchronous ACL rewrites and grants, which',
  '# can block on a whole directory subtree).',
  '# Some entries run in the daemon or orcad process, or are test harnesses outside the test-path',
  '# conventions. This is a RATCHET: counts may only go DOWN.',
  '# Prune after removing launches: pnpm check:main-sync-spawn-ratchet --prune'
]

function normalized(file) {
  return file.replaceAll('\\', '/')
}

function isCheckedSource(file) {
  return /\.(?:[cm]?[jt]s|tsx)$/.test(file) && isRatchetedSourcePath(file)
}

function isGatedLocalModule(file) {
  return GATED_LOCAL_MODULE_KEYS.has(normalized(file).replace(/\.[cm]?[jt]sx?$/, ''))
}

export const gatedSymbolsFor = collector.gatedSymbolsFor
export const collectSyncLaunchUses = collector.collectUses
export const adviceFor = collector.adviceFor

export function isRatchetedSourcePath(file) {
  return (
    SCAN_DIRECTORIES.some((directory) => file.startsWith(`${directory}/`)) &&
    isMainBlockingSource(file) &&
    !file.endsWith('.d.ts') &&
    !isTestOnlySourcePath(file)
  )
}

export function countSyncSpawnUses(sources, cache) {
  const counts = new Map()
  const symbols = new Map()
  for (const [file, contents] of sources) {
    if (!isRatchetedSourcePath(file)) {
      continue
    }
    if (!isGatedLocalModule(file) && !CANDIDATE_PATTERN.test(contents)) {
      continue
    }
    const key = cache && hash('sha256', `${file}\0${contents}`, 'base64url')
    if (cache) {
      const cached = cache.get(key)
      if (cached !== undefined) {
        if (cached !== 0) {
          counts.set(file, cached[0])
          symbols.set(file, cached[1])
        }
        continue
      }
    }
    if (!collector.couldMatch(file, contents, describeSourceText(file, contents))) {
      cache?.set(key, 0)
      continue
    }
    const uses = collectSyncLaunchUses(file, contents)
    if (uses.count > 0) {
      counts.set(file, uses.count)
      symbols.set(file, uses.symbols)
      cache?.set(key, [uses.count, uses.symbols])
    } else {
      cache?.set(key, 0)
    }
  }
  return { counts, symbols }
}

export function* collectSyncSpawnSources(root = ROOT) {
  if (existsSync(path.join(root, '.git'))) {
    yield* trackedSourceEntries(root, SCAN_DIRECTORIES, isCheckedSource)
    return
  }
  const files = globSync(
    SCAN_DIRECTORIES.map((directory) => `${directory}/**/*.*`),
    { cwd: root, exclude: ['**/node_modules/**'] }
  )
    .map(normalized)
    .filter(isCheckedSource)
    .sort()
  for (const file of files) {
    yield [file, readFileSync(path.join(root, file), 'utf8')]
  }
}

function* collectCandidateSources(root = ROOT) {
  if (!existsSync(path.join(root, '.git'))) {
    yield* collectSyncSpawnSources(root)
    return
  }
  const seenLocal = new Set()
  // Stream through the shared tree snapshot when present so candidate contents never pile up in RAM.
  const entries = process.env.ORCA_RATCHET_TREE_SNAPSHOT
    ? trackedSourceEntries(root, SCAN_DIRECTORIES, isCheckedSource, CANDIDATE_NEEDLES)
    : readTrackedSourcesMatching(root, SCAN_DIRECTORIES, CANDIDATE_NEEDLES, isCheckedSource)
  for (const [file, contents] of entries) {
    if (isGatedLocalModule(file)) {
      seenLocal.add(file)
    }
    yield [file, contents]
  }
  // Include local gated modules even if one uses its own symbol without naming its file or `\`.
  for (const moduleKey of GATED_LOCAL_MODULE_KEYS) {
    for (const ext of SOURCE_EXTENSIONS) {
      const file = `${moduleKey}${ext}`
      if (seenLocal.has(file) || !isCheckedSource(file)) {
        continue
      }
      const absolute = path.join(root, file)
      if (existsSync(absolute)) {
        yield [file, readFileSync(absolute, 'utf8')]
      }
    }
  }
}

function collectCounts(root) {
  if (!existsSync(path.join(root, '.git'))) {
    return countSyncSpawnUses(collectSyncSpawnSources(root))
  }
  const cache = openCloneResultCache(root, {
    name: 'main-sync-spawn-v1',
    disableVariable: 'ORCA_MAIN_SYNC_SPAWN_CACHE',
    signature: () => analysisSignature(import.meta.filename, ['typescript-api']),
    maxEntries: 30_000
  })
  const result = countSyncSpawnUses(collectCandidateSources(root), cache)
  cache.save()
  return result
}

export function main(root = ROOT) {
  const { counts, symbols } = collectCounts(root)
  const { grown, shrunk } = diffCounts(
    counts,
    parseCountBaseline(readFileSync(path.join(root, BASELINE_PATH), 'utf8'))
  )
  for (const { file, now, allowed } of grown) {
    console.error(
      `::error file=${file}::${now} synchronous launch use(s), baseline allows ${allowed}. They block the main thread. ${adviceFor(symbols.get(file))}`
    )
  }
  for (const { file, now, allowed } of shrunk) {
    console.error(
      `::error file=${file}::${now} synchronous launch use(s), baseline still allows ${allowed}. Run: pnpm check:main-sync-spawn-ratchet --prune`
    )
  }
  if (grown.length + shrunk.length > 0) {
    return 1
  }
  console.log(
    `Main sync-spawn ratchet OK — ${totalCount(counts)} use(s) in ${counts.size} legacy file(s).`
  )
  return 0
}

export function prune(root = ROOT) {
  const { counts } = collectCounts(root)
  const kept = pruneCountBaseline(root, BASELINE_PATH, BASELINE_HEADER, counts)
  console.log(`Pruned ${BASELINE_PATH} to ${kept} use(s).`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  if (process.argv[2] === '--prune') {
    prune()
  }
  process.exitCode = main()
}
