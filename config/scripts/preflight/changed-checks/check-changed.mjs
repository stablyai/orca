// Pre-handoff gate: runs the checks a change's paths need, in parallel, printing failures in full.
import '../../test-runtime/environment/remove-live-orca-env.mjs'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  collectChangedFiles,
  computePassHash,
  readPassHash,
  writePassHash
} from './check-changed-pass-cache.mjs'
import { isUnitTestFile, selectUnitTests } from './check-changed-direct-tests.mjs'
import { cmdEscapedLength, runMobileTests } from './check-changed-mobile-tests.mjs'
import { planChangedChecks } from './check-changed-selection.mjs'
import { isCodeQualityInput, LINTABLE } from './code-quality-inputs.mjs'
import {
  BUN_PREFERRED_RATCHETS,
  MAIN_BLOCKING_RATCHET_ENV,
  MAIN_BLOCKING_RATCHETS,
  ratchetTreeEnv
} from '../../static-analysis/ratchet-runner/run-ratchets.mjs'
import { acquireHostTypecheckLease } from '../../typecheck/project-execution/typecheck-host-memory-lease.mjs'
import { hostLeaseDirectory } from '../../typecheck/project-execution/typecheck-host-memory-lease-store.mjs'
import { threadArguments } from '../../tool-invocation/few-files-threads.mjs'
import { isRatchetScript } from '../../static-analysis/ratchet-runner/ratchet-script-name.mjs'
import { resolveOxcCliInvocation } from '../../tool-invocation/oxc-cli-invocation.mjs'

const OUTPUT_TAIL_LINES = 200
const HEARTBEAT_MS = 60_000
const DEFAULT_STEP_TIMEOUT_MINUTES = 30
// Windows caps a command line near 32K characters; past this, lint the whole tree instead.
const MAX_PATH_ARGUMENT_CHARS = 24_000
// Leave room under cmd.exe's 8,191-character limit for the executable, flags, and report path.
const MAX_MOBILE_SHELL_PATH_CHARS = 6_000
// Concurrent agents each run this gate; automatic Vitest sizing per run overloaded shared hosts.
const DEFAULT_VITEST_MAX_WORKERS = '2'
// One gate keeps about 8 cores busy; more at once only slow each other down.
const CORES_PER_GATE = 8

function parseArgs(argv) {
  const options = {
    force: false,
    related: false,
    base: null,
    maxWorkers: null,
    stepTimeoutMs: DEFAULT_STEP_TIMEOUT_MINUTES * 60_000
  }
  for (const argument of argv) {
    if (argument === '--') {
      continue
    } else if (argument === '--force') {
      options.force = true
    } else if (argument === '--related') {
      options.related = true
    } else if (argument.startsWith('--base=')) {
      options.base = argument.slice('--base='.length)
    } else if (/^--max-?workers=\d+$/i.test(argument)) {
      options.maxWorkers = argument.split('=')[1]
    } else if (/^--timeout=\d+$/.test(argument)) {
      options.stepTimeoutMs = Number(argument.split('=')[1]) * 60_000
    } else {
      throw new Error(
        `Unknown option ${argument}. Use --force, --related, --base=<ref>, --maxWorkers=<n>, --timeout=<minutes>.`
      )
    }
  }
  return options
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
}

function gitShow(root, spec) {
  const result = spawnSync('git', ['show', spec], {
    cwd: root,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore']
  })
  return result.status === 0 ? result.stdout : null
}

export function resolveMergeBase(root, requested) {
  for (const candidate of [requested, process.env.ORCA_CODE_QUALITY_BASE, 'origin/main', 'main']) {
    if (!candidate) {
      continue
    }
    const verified = spawnSync(
      'git',
      ['rev-parse', '--verify', '--quiet', `${candidate}^{commit}`],
      {
        cwd: root,
        stdio: 'ignore'
      }
    )
    if (verified.status === 0) {
      return { ref: candidate, mergeBase: git(root, ['merge-base', candidate, 'HEAD']) }
    }
  }
  throw new Error('No base: fetch origin/main or pass --base=<ref>.')
}

function seconds(startedAt) {
  return `${((performance.now() - startedAt) / 1000).toFixed(1)}s`
}

function tail(text) {
  const lines = text.trimEnd().split(/\r?\n/)
  if (lines.length <= OUTPUT_TAIL_LINES) {
    return lines.join('\n')
  }
  return [
    `… ${lines.length - OUTPUT_TAIL_LINES} earlier lines omitted`,
    ...lines.slice(-OUTPUT_TAIL_LINES)
  ].join('\n')
}

function fitsCommandLine(files) {
  return files.reduce((total, file) => total + file.length + 1, 0) <= MAX_PATH_ARGUMENT_CHARS
}

function chunkForCommandLine(
  files,
  limit = MAX_PATH_ARGUMENT_CHARS,
  measure = (file) => file.length + 1
) {
  /** @type {string[][]} */
  const chunks = []
  let length = 0
  for (const file of files) {
    const added = measure(file)
    if (added > limit) {
      throw new Error(`Test file path exceeds the command-line budget: ${file}`)
    }
    if (chunks.length === 0 || length + added > limit) {
      chunks.push([])
      length = 0
    }
    chunks.at(-1).push(file)
    length += added
  }
  return chunks
}

export function chunkMobileTestFiles(files, platform = process.platform) {
  return platform === 'win32'
    ? chunkForCommandLine(files, MAX_MOBILE_SHELL_PATH_CHARS, (file) =>
        cmdEscapedLength(`./${file}`)
      )
    : chunkForCommandLine(files)
}

// Why before importing @orca/process-host: its dist is what this builds, and a cache hit skips both.
function buildWorkspacePackages(root, env) {
  const script = 'config/scripts/workspace-package-build/build-workspace-packages.mjs'
  const result = spawnSync(process.execPath, [script], {
    cwd: root,
    env,
    encoding: 'utf8',
    windowsHide: true
  })
  if (result.status !== 0) {
    console.error(tail(`${result.stdout ?? ''}${result.stderr ?? result.error?.message ?? ''}`))
    throw new Error('Workspace package build failed.')
  }
}

/** The changed files under a check's root, or the root when another input changed or too many did. */
function oxlintTargets({ oxlintRoot, wholeTreeInputs }, files, existing) {
  const targets = existing.filter(
    (file) => file.startsWith(`${oxlintRoot}/`) && LINTABLE.test(file)
  )
  return targets.length === 0 ||
    files.some((file) => wholeTreeInputs.test(file)) ||
    !fitsCommandLine(targets)
    ? [oxlintRoot]
    : targets
}

const scriptName = (check) => path.basename(check.args?.[0] ?? '')

export function buildTasks(root, plan, { files, mergeBase, maxWorkers, bun, transitive, treeEnv }) {
  const node = process.execPath
  const oxlint = resolveOxcCliInvocation('oxlint', 'oxlint', root)
  const oxfmt = resolveOxcCliInvocation('oxfmt', 'oxfmt', root)
  const existing = files.filter((file) => existsSync(path.join(root, file)))
  const step = (program, args) => ({ program, args })
  const tasks = []

  if (plan.typecheckProjects.length > 0) {
    tasks.push({
      name: `typecheck (${plan.typecheckProjects.map((config) => path.basename(config, '.json')).join(', ')})`,
      steps: [
        step(node, [
          'config/scripts/typecheck/project-execution/run-typecheck-projects-in-parallel.mjs',
          ...plan.typecheckProjects.map((config) => `--project=${config}`)
        ])
      ]
    })
  }
  const { related, colocated, explicit, error } = selectUnitTests(root, plan.unitTests, {
    transitive
  })
  const isMobile = (file) => file.startsWith('mobile/')
  const rootRelated = related.filter((file) => !isMobile(file) || !isUnitTestFile(file))
  const useRelated = (transitive || error !== null) && rootRelated.length > 0
  const rootFiles = (useRelated ? colocated : explicit).filter((file) => !isMobile(file))
  const mobileFiles = explicit.filter(isMobile).map((file) => file.slice('mobile/'.length))
  if (useRelated || rootFiles.length > 0 || mobileFiles.length > 0) {
    const workers = `--maxWorkers=${maxWorkers ?? DEFAULT_VITEST_MAX_WORKERS}`
    const vitest = (selection) => ({
      ...step(node, [
        'config/scripts/test-runtime/execution-policy/run-vitest.mjs',
        ...selection,
        '--config',
        'config/vitest.config.ts',
        '--passWithNoTests',
        workers
      ]),
      label: `root Vitest (${selection[0]})`,
      independent: true
    })
    const groups = []
    if (useRelated || rootFiles.length > 0) {
      groups.push([
        step(node, [
          'config/scripts/native-build/node-addons/ensure-native-runtime.mjs',
          '--runtime=node'
        ]),
        ...(useRelated
          ? [
              vitest(
                fitsCommandLine(rootRelated)
                  ? ['related', '--run', ...rootRelated]
                  : ['run', `--changed=${mergeBase}`]
              )
            ]
          : []),
        ...chunkForCommandLine(rootFiles).map((chunk) => vitest(['run', ...chunk]))
      ])
    }
    // Keep root and mobile Vitest runs serial so the worker cap applies across both.
    if (mobileFiles.length > 0) {
      groups.push(
        chunkMobileTestFiles(mobileFiles).map((chunk) => ({
          label: 'mobile Vitest',
          independent: true,
          run: (context) => runMobileTests(context, chunk, workers)
        }))
      )
    }
    if (error) {
      groups.push([
        {
          label: 'mobile test selection',
          run: () => {
            throw new Error(`Could not discover mobile tests importing changed files: ${error}`)
          }
        }
      ])
    }
    tasks.push({
      name: useRelated ? 'unit tests (related)' : 'unit tests',
      groups
    })
  }
  if (plan.staticAnalysis && files.some(isCodeQualityInput)) {
    tasks.push({
      name: 'changed-code quality',
      steps: [
        step(node, [
          'config/scripts/preflight/changed-checks/check-changed-code-quality.mjs',
          mergeBase
        ])
      ]
    })
  }
  if (plan.staticAnalysis) {
    tasks.push({
      name: 'CI jobs of moved files',
      steps: [
        step(node, [
          'config/scripts/preflight/changed-checks/check-moved-file-ci-jobs.mjs',
          mergeBase
        ])
      ]
    })
    if (existing.length > 0) {
      tasks.push({
        name: 'format',
        steps: [
          step(oxfmt.command, [
            ...oxfmt.prefixArgs,
            '--check',
            '--no-error-on-unmatched-pattern',
            ...(fitsCommandLine(existing)
              ? [...threadArguments(existing.length), ...existing]
              : ['.'])
          ])
        ]
      })
    }
    const lintable = existing.filter((file) => LINTABLE.test(file))
    if (lintable.length > 0) {
      const wholeTree = !fitsCommandLine(lintable)
      tasks.push({
        name: 'oxlint',
        steps: [
          step(oxlint.command, [
            ...oxlint.prefixArgs,
            '--quiet',
            '--no-error-on-unmatched-pattern',
            ...(wholeTree ? [] : [...threadArguments(lintable.length), ...lintable])
          ])
        ]
      })
    }
  }
  const scripts = new Set(plan.checks.map(scriptName))
  const coalesceMainBlocking = [...MAIN_BLOCKING_RATCHETS].every((script) => scripts.has(script))
  if (coalesceMainBlocking) {
    tasks.push({
      name: 'main-blocking ratchets (sync-fs, api, helper)',
      steps: [
        {
          ...step(bun(), [
            'config/scripts/static-analysis/ratchet-runner/run-main-blocking-ratchets.mjs'
          ]),
          extraEnv: { ...treeEnv, ...MAIN_BLOCKING_RATCHET_ENV }
        }
      ]
    })
  }
  for (const check of plan.checks) {
    if (coalesceMainBlocking && MAIN_BLOCKING_RATCHETS.has(scriptName(check))) {
      continue
    }
    const useBun = check.runtime === 'bun' || BUN_PREFERRED_RATCHETS.has(scriptName(check))
    tasks.push({
      name: check.name,
      steps: [
        check.oxlint
          ? step(oxlint.command, [
              ...oxlint.prefixArgs,
              ...check.oxlint,
              '--no-error-on-unmatched-pattern',
              ...oxlintTargets(check, files, existing)
            ])
          : {
              ...step(useBun ? bun(check.fallback) : node, check.args),
              extraEnv: MAIN_BLOCKING_RATCHETS.has(scriptName(check))
                ? { ...treeEnv, ...MAIN_BLOCKING_RATCHET_ENV }
                : treeEnv
            }
      ]
    })
  }
  return tasks
}

export async function runTask(task, { root, env, runProcess, stepTimeoutMs }) {
  const startedAt = performance.now()
  const failures = []
  const warnings = []
  const timeoutMs = stepTimeoutMs || null
  for (const steps of task.groups ?? [task.steps]) {
    for (const { program, args, extraEnv, label = args?.[0], independent, run } of steps) {
      let output
      try {
        const result = await (run
          ? run({ root, env, runProcess, timeoutMs })
          : runProcess(
              { program, args, cwd: root, env: { ...env, ...extraEnv }, timeoutMs },
              'tail'
            ))
        if (result.code === 0 && !result.timedOut) {
          warnings.push(...(result.stderr?.match(/^warning: .*/gm) ?? []))
          continue
        }
        output = result.stdout + result.stderr
        if (result.timedOut) {
          output += `\nTimed out after ${stepTimeoutMs / 60_000} min; pass --timeout=<minutes> to extend.`
        }
        output ||= `exited with code ${result.code}`
      } catch (error) {
        output = error.message ?? String(error)
      }
      failures.push([label, tail(output)].filter(Boolean).join('\n'))
      if (!independent) {
        break
      }
    }
  }
  return {
    task,
    ok: failures.length === 0,
    output: (failures.length > 0 ? failures : warnings).join('\n'),
    elapsed: seconds(startedAt)
  }
}

/** Waits for a turn on this host, so concurrent agents' gates queue instead of thrashing. */
async function acquireGateTurn() {
  if (process.env.CI || process.env.ORCA_CHECK_CHANGED_QUEUE === '0') {
    return null
  }
  const slots = Math.max(1, Math.floor(availableParallelism() / CORES_PER_GATE))
  const startedAt = performance.now()
  let lastPosition
  let nextNotice = startedAt + 15_000
  const turn = await acquireHostTypecheckLease({
    heapGib: 1,
    budgetGib: slots,
    leaseDir: hostLeaseDirectory('check-changed'),
    onWait(position, total) {
      if ((position && position !== lastPosition) || performance.now() >= nextNotice) {
        const place = position ? ` position ${position} of ${total}` : ''
        console.log(
          `check:changed queue${place}, waiting ${seconds(startedAt)} (host limit ${slots})`
        )
        lastPosition = position
        nextNotice = performance.now() + 15_000
      }
    }
  })
  if (lastPosition !== undefined) {
    console.log(`check:changed waited ${seconds(startedAt)} in the queue.`)
  }
  return turn
}

async function runPool(tasks, concurrency, run) {
  const results = []
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(concurrency, tasks.length) }, async () => {
      while (next < tasks.length) {
        results.push(await run(tasks[next++]))
      }
    })
  )
  return results
}

export function planForFiles(root, files, readVersions) {
  return planChangedChecks(files, {
    scriptsDir: path.join(root, 'config', 'scripts'),
    listDirectory: (directory) => {
      try {
        return readdirSync(path.join(root, directory))
      } catch {
        return []
      }
    },
    readVersions
  })
}

function pendingChanges(root, { options, ref, mergeBase }) {
  const files = collectChangedFiles(root, mergeBase)
  if (files.length === 0) {
    console.log(`check:changed: no changes against ${ref}.`)
    return null
  }
  const previous = !options.force && !options.related && readPassHash(root)
  // A large file list triggers whole-tree formatting. Hash possible immediate runs before planning.
  const metadataOnly = fitsCommandLine(files) && !files.some((file) => LINTABLE.test(file))
  const hash = previous || metadataOnly ? computePassHash(root, mergeBase, files) : null
  if (previous && previous === hash) {
    console.log('Nothing changed since last passing run.')
    return null
  }
  return { files, hash, metadataOnly }
}

function inputsStillMatch(root, mergeBase, hash) {
  return computePassHash(root, mergeBase, collectChangedFiles(root, mergeBase)) === hash
}

function planChecks(root, mergeBase, files) {
  // Working-tree and merge-base text; null where the file is absent on that side.
  return planForFiles(root, files, (file) => [
    existsSync(path.join(root, file)) && statSync(path.join(root, file)).isFile()
      ? readFileSync(path.join(root, file), 'utf8')
      : null,
    gitShow(root, `${mergeBase}:${file}`)
  ])
}

// Formatting and diff checks need no build slot.
async function metadataPlan(root, { options, mergeBase }, files) {
  const plan = planChecks(root, mergeBase, files)
  const { checks, typecheckProjects, unitTests } = plan
  if (checks.length || typecheckProjects.length || unitTests.colocated.length) {
    return null
  }
  if (!unitTests.related.length) {
    return plan
  }
  // A workflow or JSON file may have direct importers. Discovery errors need the normal fallback.
  if (options.related) {
    return null
  }
  const { explicit, error } = selectUnitTests(root, unitTests)
  if (error !== null || explicit.length) {
    return null
  }
  const { workspacePackagesCurrent } =
    await import('../../workspace-package-build/build-workspace-packages.mjs')
  if (!workspacePackagesCurrent(root)) {
    return null
  }
  return { ...plan, unitTests: { related: [], colocated: [] } }
}

export async function main(root, argv) {
  const startedAt = performance.now()
  const options = parseArgs(argv)
  const context = { options, startedAt, ...resolveMergeBase(root, options.base) }
  const initial = pendingChanges(root, context)
  if (!initial) {
    return 0
  }
  const plan = initial.metadataOnly ? await metadataPlan(root, context, initial.files) : null
  if (plan && inputsStillMatch(root, context.mergeBase, initial.hash)) {
    const status = await runChecks(root, context, initial, plan)
    if (status !== null) {
      return status
    }
  }
  const turn = await acquireGateTurn()
  try {
    // Edits, reverts or a passing run in this checkout can all arrive during the wait.
    const current = turn || initial.metadataOnly ? pendingChanges(root, context) : initial
    return current ? await runChecks(root, context, current) : 0
  } finally {
    turn?.release()
  }
}

async function runChecks(root, { options, ref, mergeBase, startedAt }, change, preparedPlan) {
  const { files } = change
  const hash = change.hash ?? computePassHash(root, mergeBase, files)
  const plan = preparedPlan ?? planChecks(root, mergeBase, files)
  const env = {
    ...process.env,
    ORCA_BACKGROUND_LAUNCH: '1',
    // Checks already run side by side; Go and Rust tools' default thread per core only adds overhead.
    GOMAXPROCS: process.env.GOMAXPROCS ?? '4',
    RAYON_NUM_THREADS: process.env.RAYON_NUM_THREADS ?? '2',
    // Why: spawned gates that read the base themselves (flaky-test ratchet) must use --base too.
    ORCA_CODE_QUALITY_BASE: mergeBase,
    ...(process.stdout.isTTY ? { FORCE_COLOR: '1' } : {})
  }
  if (process.stdout.isTTY) {
    delete env.NO_COLOR
  }
  if (
    plan.typecheckProjects.length > 0 ||
    plan.unitTests.related.length + plan.unitTests.colocated.length > 0
  ) {
    buildWorkspacePackages(root, env)
  }
  const { runProcess, runProcessSync } = await import('@orca/process-host')
  const { resolvePinnedBunExecutable } =
    await import('../../tool-invocation/pinned-bun-executable.mjs')
  let resolvedBun
  const bun = (fallback) => {
    if (resolvedBun === undefined) {
      resolvedBun = resolvePinnedBunExecutable(root, runProcessSync)
    }
    return resolvedBun ?? (fallback === 'node' ? process.execPath : 'bun')
  }
  const ratchetCount = plan.checks.filter((check) => isRatchetScript(scriptName(check))).length
  const tasks = buildTasks(root, plan, {
    treeEnv: await ratchetTreeEnv(root, ratchetCount),
    files,
    mergeBase,
    maxWorkers: options.maxWorkers,
    bun,
    transitive: options.related
  })
  console.log(
    `check:changed: ${files.length} changed file(s) since ${ref} (${mergeBase.slice(0, 10)}); running ${tasks.length} check(s).`
  )

  // Typecheck and tests lead the queue: they take longest, so the short checks fill in around them.
  const concurrency = Math.max(3, Math.floor(availableParallelism() / 3))
  const running = new Map()
  // Why: output is buffered until a task ends, so long test runs would otherwise look hung.
  const heartbeat = setInterval(() => {
    const active = [...running].map(([name, taskStartedAt]) => `${name} ${seconds(taskStartedAt)}`)
    console.log(`… ${seconds(startedAt)} elapsed; running: ${active.join(', ')}`)
  }, HEARTBEAT_MS)
  heartbeat.unref()
  const results = await runPool(tasks, concurrency, async (task) => {
    running.set(task.name, performance.now())
    const result = await runTask(task, {
      root,
      env,
      runProcess,
      stepTimeoutMs: options.stepTimeoutMs
    })
    running.delete(task.name)
    if (result.ok) {
      console.log([`✓ ${task.name} (${result.elapsed})`, result.output].filter(Boolean).join('\n'))
    } else {
      console.error(`\n✗ ${task.name} (${result.elapsed})\n${result.output}`)
    }
    return result
  }).finally(() => clearInterval(heartbeat))
  const failed = results.filter((result) => !result.ok)
  if (failed.length > 0) {
    console.error(
      `\n✗ ${failed.length} of ${results.length} check(s) failed in ${seconds(startedAt)}: ${failed.map((result) => result.task.name).join(', ')}`
    )
    return 1
  }
  // An edit during file-only checks can add tests or a build. Replan under the normal queue.
  if (preparedPlan && !inputsStillMatch(root, mergeBase, hash)) {
    console.log('Files changed during preflight. Checking the updated diff.')
    return null
  }
  writePassHash(root, hash)
  console.log(`✓ ${results.length} check(s) passed in ${seconds(startedAt)}.`)
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim()
    process.exitCode = await main(root, process.argv.slice(2))
  } catch (error) {
    console.error(`check:changed: ${error.message ?? error}`)
    process.exitCode = 1
  }
}
