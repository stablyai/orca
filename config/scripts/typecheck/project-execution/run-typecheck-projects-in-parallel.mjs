import { runProcessSync, spawnProcess } from '@orca/process-host'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { availableParallelism, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  readPinnedBunVersion,
  resolvePinnedBunExecutable
} from '../../tool-invocation/pinned-bun-executable.mjs'
import { prepareBunTypecheck } from './bun-typecheck-cache.mjs'
import { resolveTsrsTypecheckCommand, supportsTsrs } from './tsrs-typecheck-compiler.mjs'
import {
  acquireHostTypecheckLease,
  isHostTypecheckTerminating
} from './typecheck-host-memory-lease.mjs'

const BYTES_PER_GIB = 1024 ** 3

// Admit by measured peak tsc heap, not cores alone: node+web exceed 16GB runners and cold web peaks ~9.1GB (#28662).
export const TYPECHECK_PROJECTS = [
  { config: 'config/tsconfig.node.json', heapGib: 7 },
  { config: 'config/tsconfig.tc.web.json', heapGib: 10 },
  { config: 'config/tsconfig.cli.json', heapGib: 2 },
  { config: 'config/tsconfig.tc.bot-evals.json', heapGib: 2 },
  // Root projects exclude workspace package tests; each runs with its package's compiler.
  { config: 'src/packages/process-host/tsconfig.test.json', heapGib: 1 },
  { config: 'src/packages/quibo/tsconfig.test.json', heapGib: 1 },
  { config: 'src/packages/quibo-engine/tsconfig.test.json', heapGib: 1 }
]

// Selected only by --project: mobile is a separate install, and process-host source is already covered by tsconfig.node.json.
export const MOBILE_TYPECHECK_PROJECTS = [
  { config: 'mobile/tsconfig.json', heapGib: 2 },
  { config: 'mobile/tsconfig.test.json', heapGib: 3 }
]

export const EXTRA_TYPECHECK_PROJECTS = [
  { config: 'src/packages/process-host/tsconfig.json', heapGib: 1 },
  { config: 'src/packages/quibo/tsconfig.json', heapGib: 1 },
  { config: 'src/packages/quibo-engine/tsconfig.json', heapGib: 1 }
]

// The OS, node itself, and the runner agent need their share; the rest is what tsc may hold.
export function admissibleHeapGib(totalBytes) {
  return Math.max(1, (totalBytes / BYTES_PER_GIB) * 0.75)
}

// Schedule heaviest first within core/memory budgets; oversized project runs alone so small hosts still progress.
export function planTypecheckBatches(projects, { budgetGib, parallelism }) {
  const pending = [...projects].sort((left, right) => right.heapGib - left.heapGib)
  const batches = []

  while (pending.length > 0) {
    const batch = []
    let claimed = 0

    for (let index = 0; index < pending.length;) {
      const project = pending[index]
      const admit =
        batch.length === 0 || (batch.length < parallelism && claimed + project.heapGib <= budgetGib)

      if (admit) {
        batch.push(project)
        claimed += project.heapGib
        pending.splice(index, 1)
      } else {
        index += 1
      }
    }

    batches.push(batch)
  }

  return batches
}

const repoRoot = fileURLToPath(new URL('../../../..', import.meta.url))

export function resolveProjectCompilerInfo(config, root = repoRoot) {
  const require = createRequire(join(resolve(root, dirname(config)), 'package.json'))
  const manifestPath = require.resolve('typescript/package.json')
  const { bin, version } = JSON.parse(readFileSync(manifestPath, 'utf8'))
  return { program: join(dirname(manifestPath), typeof bin === 'string' ? bin : bin.tsc), version }
}

export function resolveProjectCompiler(config, root = repoRoot) {
  return resolveProjectCompilerInfo(config, root).program
}

// Compiler upgrades require a new parity comparison.
export const BUN_TYPESCRIPT_VERSION = '7.0.2'

export function parseTypecheckOptions(args) {
  const options = {
    compiler: 'auto',
    bunConcurrency: 2,
    bunThreads: 4,
    checkers: null,
    projects: TYPECHECK_PROJECTS
  }
  const selected = new Set()
  for (const argument of args) {
    if (/^--compiler=(auto|tsrs|bun|native)$/.test(argument)) {
      options.compiler = argument.slice('--compiler='.length)
    } else if (argument.startsWith('--bun-concurrency=')) {
      options.bunConcurrency = Number(argument.slice('--bun-concurrency='.length))
    } else if (argument.startsWith('--bun-threads=')) {
      options.bunThreads = Number(argument.slice('--bun-threads='.length))
    } else if (argument.startsWith('--checkers=')) {
      options.checkers = Number(argument.slice('--checkers='.length))
    } else if (argument.startsWith('--project=')) {
      const config = argument.slice('--project='.length)
      const project = [
        ...TYPECHECK_PROJECTS,
        ...MOBILE_TYPECHECK_PROJECTS,
        ...EXTRA_TYPECHECK_PROJECTS
      ].find((candidate) => candidate.config === config)
      if (!project) {
        throw new Error(`Unknown typecheck project: ${config}`)
      }
      selected.add(project)
    } else {
      throw new Error(`Unknown typecheck option: ${argument}`)
    }
  }
  for (const [name, value, limit] of [
    ['concurrency', options.bunConcurrency, 4],
    ['threads', options.bunThreads, 16]
  ]) {
    if (!Number.isInteger(value) || value < 1 || value > limit) {
      throw new Error(`Bun ${name} must be an integer from 1 to ${limit}`)
    }
  }
  if (options.checkers !== null && (!Number.isInteger(options.checkers) || options.checkers < 1)) {
    throw new Error('Checkers must be a positive integer')
  }
  if (selected.size > 0) {
    options.projects = [...selected]
  }
  return options
}

const NATIVE_COMPILER_HINT = 'pass --compiler=native'

const recoveryAdvice = (action, fallbackHint) =>
  fallbackHint ? `${action}, or ${fallbackHint}.` : `${action}.`

export function resolveTypecheckBunExecutable(root, fallbackHint, execute = runProcessSync) {
  let timeoutMessage
  const executable = resolvePinnedBunExecutable(root, (options) => {
    const result = execute(options)
    if (result.timedOut) {
      timeoutMessage = `Bun version probe timed out after ${options.timeoutMs} ms: ${options.program}. ${recoveryAdvice('Retry when the host is less busy', fallbackHint)}`
    }
    return result
  })
  // Optional Bun callers still fall back; required typechecks must explain a timeout.
  if (timeoutMessage) {
    throw new Error(timeoutMessage)
  }
  return executable
}

export function selectTypecheckCompiler(
  compiler,
  {
    root,
    resolveBunExecutable,
    fallbackHint = NATIVE_COMPILER_HINT,
    platform = process.platform,
    arch = process.arch
  }
) {
  if (compiler === 'auto') {
    compiler = 'bun'
  }
  if (compiler === 'tsrs' && !supportsTsrs(platform, arch)) {
    throw new Error(`tsrs is unavailable on ${platform}/${arch}; use --compiler=bun.`)
  }
  if (compiler === 'native' || compiler === 'tsrs') {
    return { compiler }
  }
  const bunExecutable = resolveBunExecutable(root, fallbackHint)
  if (!bunExecutable) {
    throw new Error(
      `Bun ${readPinnedBunVersion(root)} from devDependencies is missing; ${recoveryAdvice('run pnpm install', fallbackHint)}`
    )
  }
  return { compiler, bunExecutable }
}

export function typecheckBatches(projects, { compiler, bunConcurrency, memoryBytes, parallelism }) {
  return planTypecheckBatches(
    compiler === 'native'
      ? projects
      : projects.map((project) => ({ ...project, heapGib: compiler === 'tsrs' ? 7 : 4 })),
    {
      budgetGib: admissibleHeapGib(memoryBytes),
      parallelism:
        compiler === 'bun'
          ? Math.min(parallelism, bunConcurrency)
          : compiler === 'tsrs'
            ? Math.min(parallelism, 2)
            : parallelism
    }
  )
}

const checkerArgs = (checkers) => (checkers ? ['--checkers', String(checkers)] : [])

export function resolveTypecheckCommand(
  config,
  { compiler, bunExecutable, bunThreads, checkers = null, root, cwd = root }
) {
  if (compiler === 'tsrs') {
    const command = resolveTsrsTypecheckCommand(config, root)
    return {
      ...command,
      args: [...command.args, ...checkerArgs(checkers)]
    }
  }
  const installedCompiler = resolveProjectCompilerInfo(config, root)
  if (compiler === 'bun' && installedCompiler.version !== BUN_TYPESCRIPT_VERSION) {
    throw new Error(
      `Bun check expects TypeScript ${BUN_TYPESCRIPT_VERSION}, but ${config} resolves ${installedCompiler.version}`
    )
  }
  if (compiler === 'bun') {
    const cache = prepareBunTypecheck(config, root, bunThreads, cwd)
    return {
      program: bunExecutable,
      finishCache: cache.finish,
      args: [
        'check',
        '-p',
        config,
        '--threads',
        String(bunThreads),
        '--no-pretty',
        '--all',
        ...cache.args
      ],
      cwd
    }
  }
  return {
    program: process.execPath,
    args: [installedCompiler.program, '--noEmit', '-p', config, ...checkerArgs(checkers)],
    cwd: root
  }
}

async function checkProject(
  config,
  { compiler, bunExecutable, bunThreads, checkers, root, spawnCompiler, onSpawn }
) {
  const { finishCache, ...command } = resolveTypecheckCommand(config, {
    compiler,
    bunExecutable,
    bunThreads,
    checkers,
    root
  })
  let success = false
  try {
    await new Promise((resolve, reject) => {
      const child = spawnCompiler({ ...command, stdio: 'inherit' })
      onSpawn?.(child)
      child.on('error', reject)
      child.on('close', (code, signal) => {
        if (signal) {
          reject(new Error(`${compiler} ${config} exited with signal ${signal}`))
        } else if (code !== 0) {
          reject(new Error(`${compiler} ${config} exited with code ${code}`))
        } else {
          resolve()
        }
      })
    })
    success = true
  } finally {
    finishCache?.(success)
  }
}

export function executeTypecheckSync({ finishCache, ...command }, execute = runProcessSync) {
  let result
  try {
    result = execute(command)
    return result
  } finally {
    finishCache?.(
      result?.code === 0 && !result.signal && !result.timedOut && !result.outputTruncated
    )
  }
}

// A container can expose host RAM while enforcing a smaller limit on the compilers.
function typecheckMemoryBytes() {
  const limit = process.constrainedMemory()
  return limit > 0 ? Math.min(totalmem(), limit) : totalmem()
}

export async function runTypecheckProjects({
  compiler = 'native',
  bunExecutable = 'bun',
  bunConcurrency = 1,
  bunThreads = 4,
  checkers = null,
  root = repoRoot,
  projects = TYPECHECK_PROJECTS,
  spawnCompiler = spawnProcess,
  memoryBytes = typecheckMemoryBytes(),
  parallelism = availableParallelism(),
  coordinateHostMemory = !process.env.CI &&
    spawnCompiler === spawnProcess &&
    process.env.ORCA_TYPECHECK_HOST_COORDINATION !== '0'
} = {}) {
  const batches = typecheckBatches(projects, { compiler, bunConcurrency, memoryBytes, parallelism })
  const budgetGib = admissibleHeapGib(memoryBytes)
  const runWithLease = async (project) => {
    if (coordinateHostMemory && isHostTypecheckTerminating()) {
      return
    }
    const lease = coordinateHostMemory
      ? await acquireHostTypecheckLease({ heapGib: project.heapGib, budgetGib })
      : null
    try {
      if (coordinateHostMemory && isHostTypecheckTerminating()) {
        return
      }
      await checkProject(project.config, {
        compiler,
        bunExecutable,
        bunThreads,
        checkers,
        root,
        spawnCompiler,
        onSpawn: (child) => lease?.attachChild(child)
      })
    } finally {
      lease?.release()
    }
  }
  if (compiler === 'bun' || compiler === 'tsrs') {
    // Keep a freed compiler slot busy while its peer finishes.
    const pending = batches.flat()
    const failures = []
    let next = 0
    await Promise.all(
      Array.from({ length: Math.max(0, ...batches.map((batch) => batch.length)) }, async () => {
        while (next < pending.length) {
          const index = next++
          try {
            await runWithLease(pending[index])
          } catch (reason) {
            failures.push({ index, reason })
          }
        }
      })
    )
    return failures.sort((left, right) => left.index - right.index).map(({ reason }) => reason)
  }
  // Every batch runs even after one fails, so a single broken project still reports the rest.
  const failures = []
  for (const batch of batches) {
    const results = await Promise.allSettled(batch.map((project) => runWithLease(project)))
    for (const result of results) {
      if (result.status === 'rejected') {
        failures.push(result.reason)
      }
    }
  }
  return failures
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const options = parseTypecheckOptions(process.argv.slice(2))
  const selection = selectTypecheckCompiler(options.compiler, {
    root: repoRoot,
    resolveBunExecutable: resolveTypecheckBunExecutable
  })
  const failures = await runTypecheckProjects({ ...options, ...selection })
  if (failures.length > 0) {
    for (const failure of failures) {
      console.error(failure.message ?? failure)
    }
    process.exit(1)
  }
}
