import { spawn, spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import { findBaseRef } from '../../git/pr-diff-base/git-pull-request-diff-base.mjs'
import { resolvePinnedBunExecutable } from '../../tool-invocation/pinned-bun-executable.mjs'
import { listTrackedFiles } from '../ratchet-baseline/ratchet-baseline.mjs'
import { createTreeSnapshot } from '../tree-snapshot/tree-snapshot.mjs'

// CI, `pnpm lint` and check:changed all discover ratchets here, by filename.
const RATCHET_SCRIPT = /^check-.+-ratchets?\.mjs$/
const RUN_ELSEWHERE = new Set([
  // Needs the PR diff base; the cross-version-wire job runs it.
  'check-runtime-launcher-protocol-ratchet.mjs',
  // Its own background preflight step, so it overlaps lint and typecheck.
  'check-main-sync-spawn-ratchet.mjs',
  // ast-grep-gates.mjs checks it from the ast-grep lint scan instead of scanning again.
  'check-flaky-test-pattern-ratchet.mjs'
])
/** These count a change against its base, so they cannot run in a clone that has no main, such as --single-branch. */
const COMPARE_WITH_BASE = new Set([
  'check-main-folder-cycle-ratchet.mjs',
  'check-relative-shared-import-ratchet.mjs',
  'check-runtime-shortcut-name-ratchet.mjs'
])
/** run-main-blocking-ratchets.mjs checks these together over one shared import graph. */
export const MAIN_BLOCKING_RATCHETS = new Set([
  'check-main-blocking-api-ratchet.mjs',
  'check-main-blocking-helper-ratchet.mjs',
  'check-main-sync-fs-ratchet.mjs'
])

/** FTL compiles TypeScript's parser for longer than these short runs can win back: a third of their CPU. */
export const MAIN_BLOCKING_RATCHET_ENV = { BUN_JSC_useFTLJIT: '0' }

export function isRatchetScript(name) {
  return RATCHET_SCRIPT.test(path.basename(name))
}

function discoverRatchetScripts(scriptsDir) {
  return readdirSync(scriptsDir, { recursive: true })
    .filter(isRatchetScript)
    .sort((a, b) => {
      const left = path.basename(a)
      const right = path.basename(b)
      return left < right ? -1 : left > right ? 1 : 0
    })
}

export function listRatchetScripts(scriptsDir) {
  return discoverRatchetScripts(scriptsDir).filter(
    (name) => !RUN_ELSEWHERE.has(path.basename(name))
  )
}

/** `max-lines` for `check-max-lines-ratchet.mjs`, `max-lines-ratchet` or `max-lines`. */
function ratchetName(script) {
  return path.basename(script, '.mjs').replace(/^check[-:]|-ratchets?$/g, '')
}

const MAIN_BLOCKING_RUNNER = path.join(
  'static-analysis',
  'ratchet-runner',
  'run-main-blocking-ratchets.mjs'
)
const HEAVY_RATCHETS = new Set([
  'check-react-compiler-compat-ratchet.mjs',
  'check-mobile-react-compiler-hazard-ratchet.mjs',
  'check-legacy-relay-fence-ratchet.mjs',
  'check-unused-export-ratchet.mjs'
])
export const BUN_PREFERRED_RATCHETS = new Set([
  ...MAIN_BLOCKING_RATCHETS,
  path.basename(MAIN_BLOCKING_RUNNER),
  'check-mobile-react-compiler-hazard-ratchet.mjs',
  'check-runtime-electron-ratchet.mjs',
  'check-legacy-relay-fence-ratchet.mjs',
  'check-bot-card-field-reader-ratchet.mjs',
  'check-layout-writer-ratchets.mjs'
])

function resolveBunRuntime(root) {
  if (process.env.ORCA_MAIN_BLOCKING_RATCHET_RUNTIME === 'bun') {
    return 'bun'
  }
  return resolvePinnedBunExecutable(
    root,
    ({ program, args, cwd, env, timeoutMs, maxOutputBytes }) => {
      const res = spawnSync(program, args, {
        cwd,
        env,
        timeout: timeoutMs,
        maxBuffer: maxOutputBytes,
        encoding: 'utf8'
      })
      return {
        code: res.status ?? 1,
        signal: res.signal,
        timedOut: res.error?.code === 'ETIMEDOUT',
        stdout: res.stdout ?? ''
      }
    }
  )
}

/** Below this many ratchets, reading the tree once up front costs more than it saves. */
const MIN_RATCHETS_FOR_SNAPSHOT = 4

/** Environment for `count` ratchets about to scan the same tree. */
export async function ratchetTreeEnv(root, count) {
  if (count < MIN_RATCHETS_FOR_SNAPSHOT) {
    return {}
  }
  try {
    return await createTreeSnapshot(root, listTrackedFiles(root, []))
  } catch (error) {
    // A full temporary disk must not fail the checks; each ratchet then reads the tree itself.
    console.warn(`Ratchets will read files one by one: ${error.message}`)
    return {}
  }
}

function runRatchet(scriptsDir, name, args, { root, bunRuntime, treeEnv }) {
  return new Promise((resolve) => {
    let output = ''
    const runtime =
      bunRuntime && BUN_PREFERRED_RATCHETS.has(path.basename(name)) ? bunRuntime : process.execPath
    const script = path.basename(name)
    const env =
      script === path.basename(MAIN_BLOCKING_RUNNER) || MAIN_BLOCKING_RATCHETS.has(script)
        ? { ...process.env, ...treeEnv, ...MAIN_BLOCKING_RATCHET_ENV }
        : { ...process.env, ...treeEnv }
    const child = spawn(runtime, [path.join(scriptsDir, name), ...args], { cwd: root, env })
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    child.on('error', (error) =>
      resolve({ name: path.basename(name), ok: false, output: `${output}${error.message}` })
    )
    child.on('close', (code) => resolve({ name: path.basename(name), ok: code === 0, output }))
  })
}

/** Ratchets to leave out of a full run; CI must have a base, so there they still run and fail. */
function ratchetsWithoutBase(root) {
  if (process.env.CI || findBaseRef(root)) {
    return new Set()
  }
  console.warn(
    `Skipped, because this clone has no origin/main to compare with: ${[...COMPARE_WITH_BASE].join(', ')}.\nTo run them: git fetch origin main:refs/remotes/origin/main`
  )
  return COMPARE_WITH_BASE
}

function selectRatchets(root, scriptsDir, names) {
  if (names.length === 0) {
    const skipped = MAIN_BLOCKING_RATCHETS.union(ratchetsWithoutBase(root))
    const separate = listRatchetScripts(scriptsDir).filter(
      (name) => !skipped.has(path.basename(name))
    )
    const isHeavy = (name) => HEAVY_RATCHETS.has(path.basename(name))
    // Schedule the heaviest ratchets first so they do not become late stragglers.
    return [
      MAIN_BLOCKING_RUNNER,
      ...separate.filter(isHeavy),
      ...separate.filter((name) => !isHeavy(name))
    ]
  }
  const discovered = discoverRatchetScripts(scriptsDir)
  return names.map((requested) => {
    const found = discovered.find((name) => ratchetName(name) === ratchetName(requested))
    if (!found) {
      throw new Error(
        `Unknown ratchet ${requested}. Known: ${discovered.map(ratchetName).join(', ')}.`
      )
    }
    return found
  })
}

function parseArgs(argv) {
  const options = { names: [], args: [], workers: Math.max(2, availableParallelism()) }
  for (const argument of argv) {
    if (argument === '--') {
      continue
    }
    if (argument === '--prune') {
      options.args = [argument]
    } else if (/^--max-?workers=[1-9]\d*$/i.test(argument)) {
      options.workers = Number(argument.split('=')[1])
    } else if (argument.startsWith('-')) {
      throw new Error(`Unknown option ${argument}. Use [name...] --prune or --maxWorkers=<n>.`)
    } else {
      options.names.push(argument)
    }
  }
  if (options.args.length > 0 && options.names.length === 0) {
    throw new Error('--prune needs a ratchet name.')
  }
  return options
}

// Whole per-script blocks, so concurrent ratchets never interleave their lines.
function printResult({ name, output }) {
  process.stdout.write(`\n▶ ${name}\n${output}`)
}

async function main(root, argv) {
  const { names, args, workers } = parseArgs(argv)
  const scriptsDir = path.join(root, 'config', 'scripts')
  const pending = selectRatchets(root, scriptsDir, names)
  const context = {
    root,
    bunRuntime: resolveBunRuntime(root),
    treeEnv: await ratchetTreeEnv(root, pending.length)
  }
  const failed = []
  await Promise.all(
    Array.from({ length: workers }, async () => {
      while (pending.length > 0) {
        const result = await runRatchet(scriptsDir, pending.shift(), args, context)
        if (result.ok) {
          printResult(result)
        } else {
          failed.push(result)
        }
      }
    })
  )
  if (failed.length > 0) {
    // Last, so passing ratchets do not bury them.
    failed.forEach(printResult)
    const failedNames = failed.map((result) => result.name).sort()
    console.error(`\nFailed ratchets: ${failedNames.join(', ')}`)
    return 1
  }
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main(process.cwd(), process.argv.slice(2))
  } catch (error) {
    console.error(`check:ratchets: ${error.message ?? error}`)
    process.exitCode = 1
  }
}
