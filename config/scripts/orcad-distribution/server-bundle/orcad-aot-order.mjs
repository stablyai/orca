import { execFile, spawn } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import process from 'node:process'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import {
  mergePortableAotOrderFiles,
  supportsBunAotOrder
} from '../../desktop-build/bun-aot-order-file.mjs'
import { ORCAD_VERSION_FILENAME } from '../../../../src/shared/remote-runtime/orcad-distribution/orcad-artifacts.ts'
import { detectHostLinuxLibc } from './orcad-bun-host-support.mjs'
import { computeOrcadFullVersion } from './orcad-artifact-version.mjs'

export const DEFAULT_ORCAD_AOT_ORDER_RELATIVE_PATH =
  'config/scripts/orcad-distribution/server-bundle/orcad-aot.order'

/** Resolves `--no-aot-order` and `--record-order` flags for `build-orcad-bun.mjs`. */
export function resolveOrcadAotOrderConfig({ argv, root, bunExecutable, enableAot }) {
  if (argv.some((token) => token === '--aot-order' || token.startsWith('--aot-order='))) {
    throw new Error(
      `--aot-order custom paths are not supported; regenerate ${DEFAULT_ORCAD_AOT_ORDER_RELATIVE_PATH} with --record-order or pass --no-aot-order.`
    )
  }
  const recordOrder = argv.includes('--record-order')
  const disableAotOrder = argv.includes('--no-aot-order')
  if (recordOrder && disableAotOrder) {
    throw new Error('--record-order cannot be combined with --no-aot-order.')
  }
  const orderFilePath = join(root, DEFAULT_ORCAD_AOT_ORDER_RELATIVE_PATH)
  const bunSupportsOrder = enableAot ? supportsBunAotOrder(bunExecutable, root) : false

  if (recordOrder) {
    if (!enableAot) {
      throw new Error('--record-order requires native --aot support.')
    }
    if (process.platform !== 'linux') {
      throw new Error(
        '--record-order is only supported on Linux (Bun --aot-record-order limitation).'
      )
    }
    if (!bunSupportsOrder) {
      throw new Error('--record-order requires Bun 1.5.0 or newer.')
    }
  }

  const useAotOrder =
    enableAot && !recordOrder && !disableAotOrder && existsSync(orderFilePath) && bunSupportsOrder

  return {
    recordOrder,
    orderFilePath,
    bunOrderArgPath: DEFAULT_ORCAD_AOT_ORDER_RELATIVE_PATH,
    useAotOrder
  }
}

const runFile = promisify(execFile)
const SERVE_READY_TIMEOUT_MS = 60_000
const SERVE_SETTLE_MS = 5_000
const SERVE_EXIT_TIMEOUT_MS = 15_000

/** Nothing is inherited: an Orca terminal exports the developer's real data folder. */
function createRecordingEnv(workDir) {
  const home = join(workDir, 'home')
  const userData = join(workDir, 'user-data')
  const temp = join(workDir, 'tmp')
  for (const dir of [home, userData, temp]) {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
  }
  return {
    PATH: '/usr/local/bin:/usr/bin:/bin',
    LANG: 'C.UTF-8',
    SHELL: '/bin/sh',
    HOME: home,
    TMPDIR: temp,
    ORCA_USER_DATA: userData,
    ORCA_USER_DATA_PATH: userData,
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_TELEMETRY_DISABLED: '1',
    DO_NOT_TRACK: '1'
  }
}

async function runStep(command, args, { cwd, env, signal }) {
  try {
    const { stdout } = await runFile(command, args, { cwd, env, signal, timeout: 60_000 })
    return stdout.trim()
  } catch (error) {
    signal.throwIfAborted()
    throw new Error(
      `[build-orcad-bun] --record-order step failed: ${args.join(' ')}: ${error.message} ${error.stdout ?? ''}`
    )
  }
}

/** Everyday client work, so its code is laid out beside the boot code instead of all over the file. */
async function runServeWork({ program, cwd, env, orderOutDir, signal }) {
  const project = join(cwd, 'project')
  mkdirSync(project)
  const identity = ['-c', 'user.name=orca', '-c', 'user.email=orca@example.invalid']
  await runStep('git', ['init', '-q'], { cwd: project, env, signal })
  await runStep('git', [...identity, 'commit', '-q', '--allow-empty', '-m', 'record'], {
    cwd: project,
    env,
    signal
  })
  const profiles = []
  for (const args of [
    ['status'],
    ['repo', 'add', '--path', project],
    ['repo', 'list'],
    ['worktree', 'list'],
    ['terminal', 'create', '--worktree', `path:${project}`, '--command', 'seq 1 20000'],
    ['terminal', 'list']
  ]) {
    const profile = join(orderOutDir, `client-${profiles.length}.order`)
    profiles.push(profile)
    await runStep(program, ['--orca-internal-child', 'cli', ...args, '--json'], {
      cwd,
      env: { ...env, BUN_AOT_ORDER_OUT: profile },
      signal
    })
  }
  return profiles
}

function exePath(pid) {
  try {
    return readlinkSync(`/proc/${pid}/exe`)
  } catch {
    return null
  }
}

/** Only this recording uses its new private folder, so a match is a process it started. */
function recordingPids(workDir) {
  return readdirSync('/proc')
    .filter((name) => /^\d+$/.test(name))
    .filter((pid) => {
      try {
        return (
          exePath(pid)?.startsWith(`${workDir}/`) ||
          readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').includes(`HOME=${workDir}/home`)
        )
      } catch {
        return false
      }
    })
    .map(Number)
}

function signalAll(pids, signal) {
  for (const pid of pids) {
    try {
      process.kill(pid, signal)
    } catch {}
  }
}

async function waitUntil(done, timeoutMs, signal) {
  const deadline = Date.now() + timeoutMs
  while (!done() && Date.now() < deadline) {
    await delay(50, undefined, { signal })
  }
  return done()
}

async function killRecordingProcesses(workDir) {
  const stopped = await waitUntil(() => {
    const pids = recordingPids(workDir)
    signalAll(pids, 'SIGKILL')
    return pids.length === 0
  }, SERVE_EXIT_TIMEOUT_MS)
  if (!stopped) {
    console.error(
      `[build-orcad-bun] --record-order left processes running: ${recordingPids(workDir).join(', ')}`
    )
  }
}

/** Boots the recording binary as a real server: load checks never reach most of what a server runs. */
async function recordServeOrder({
  slotSource,
  recordingBinary,
  workDir,
  env,
  orderOutDir,
  signal
}) {
  const slot = join(workDir, 'slot')
  cpSync(slotSource, slot, { recursive: true, verbatimSymlinks: true })
  const program = join(slot, 'orcad')
  copyFileSync(recordingBinary, program)
  // The server refuses to start unless its identity matches the swapped binary.
  rmSync(join(slot, ORCAD_VERSION_FILENAME), { force: true })
  const version = computeOrcadFullVersion(slot, {
    target: `${process.platform}-${process.arch}-${detectHostLinuxLibc() ?? 'glibc'}`,
    agentBrowserFilename:
      readdirSync(slot).find((name) => name.startsWith('agent-browser-')) ?? null,
    standalone: true
  })
  writeFileSync(join(slot, ORCAD_VERSION_FILENAME), `${version}\n`)

  const child = spawn(program, ['--port', '0', '--json', '--no-pairing'], {
    cwd: workDir,
    env: { ...env, BUN_AOT_ORDER_OUT: join(orderOutDir, 'serve-%p.order') },
    stdio: ['ignore', 'pipe', 'pipe']
  })
  let stdout = ''
  let stderr = ''
  let exited = false
  child.stdout.on('data', (chunk) => (stdout += chunk))
  child.stderr.on('data', (chunk) => (stderr += chunk))
  child.once('error', (error) => {
    stderr += error.message
    exited = true
  })
  child.once('exit', () => (exited = true))
  const ready = () => stdout.includes('"orca_server_ready"')
  await waitUntil(() => ready() || exited, SERVE_READY_TIMEOUT_MS, signal)
  if (!ready()) {
    throw new Error(`[build-orcad-bun] --record-order server did not start: ${stdout} ${stderr}`)
  }
  const clientOrders = await runServeWork({ program, cwd: workDir, env, orderOutDir, signal })
  await delay(SERVE_SETTLE_MS, undefined, { signal })
  child.kill('SIGTERM')
  await waitUntil(() => exited, SERVE_EXIT_TIMEOUT_MS, signal)
  // The terminal daemon outlives its server; SIGTERM lets it write its own profile.
  const daemons = recordingPids(workDir).filter((pid) => exePath(pid) === program)
  signalAll(daemons, 'SIGTERM')
  await waitUntil(
    () => daemons.every((pid) => exePath(pid) !== program),
    SERVE_EXIT_TIMEOUT_MS,
    signal
  )
  const serverOrder = join(orderOutDir, `serve-${child.pid}.order`)
  const others = readdirSync(orderOutDir)
    .filter((name) => name.startsWith('serve-'))
    .map((name) => join(orderOutDir, name))
    .filter((file) => file !== serverOrder)
    .sort((a, b) => readFileSync(a).length - readFileSync(b).length)
  if (others.length === 0) {
    throw new Error('[build-orcad-bun] --record-order got no profile from the terminal daemon.')
  }
  // A command's functions are few and start anew each time, so they must not be spread through the server's.
  return [...clientOrders, ...others, serverOrder]
}

/** Builds an instrumented `orcad` AOT binary in a temp dir, runs startup probes, and writes a portable `.order` profile. */
export async function recordOrcadAotOrderProfile({
  bunExecutable,
  root,
  baseBunArgs,
  orderFilePath,
  rootPackageVersion
}) {
  const slotSource = resolve(process.env.ORCAD_RECORD_ORDER_SLOT ?? join(root, 'out', 'orcad-bun'))
  if (!existsSync(join(slotSource, ORCAD_VERSION_FILENAME))) {
    throw new Error(
      `--record-order boots a real server and needs a complete orcad build: build one first or set ORCAD_RECORD_ORDER_SLOT (looked in ${slotSource}).`
    )
  }
  const tempBase = resolve(tmpdir())
  const stageDir = mkdtempSync(join(tempBase, 'orcad-bun-aot-order-stage-'))
  const isolatedCwd = mkdtempSync(join(tempBase, 'orcad-bun-aot-order-probes-'))
  const orderOutDir = join(stageDir, 'aot-order')
  const stageBinPath = join(stageDir, 'orcad')
  const interruption = new AbortController()
  const { signal } = interruption
  // Stays installed, so a second Ctrl-C can't skip the cleanup.
  for (const name of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(name, () => interruption.abort(new Error(`--record-order stopped by ${name}`)))
  }
  try {
    const env = createRecordingEnv(isolatedCwd)
    mkdirSync(orderOutDir, { recursive: true })
    const compileArgs = [...baseBunArgs, '--aot-record-order', '--outfile', stageBinPath]
    const compile = spawn(bunExecutable, compileArgs, { cwd: root, stdio: 'inherit', signal })
    const status = await new Promise((resolveStatus) => {
      compile.once('exit', (code, killedBy) => resolveStatus(code ?? killedBy))
      // An interrupt also reports an error; only a compiler that never started has no exit.
      compile.once('error', (error) => {
        if (!compile.pid) {
          resolveStatus(error.message)
        }
      })
    })
    signal.throwIfAborted()
    if (status !== 0) {
      throw new Error(`bun build --compile --aot-record-order failed (${status})`)
    }
    const probes = [
      { name: 'loadcheck', args: ['--orcad-smoke-load-check'], extraEnv: {} },
      {
        name: 'daemon',
        args: ['--orca-internal-child', 'daemon-entry'],
        extraEnv: { ORCA_DAEMON_ENTRY_LOAD_CHECK: '1' }
      },
      {
        name: 'relay',
        args: ['--orca-internal-child', 'daemon-relay-entry'],
        extraEnv: { ORCA_DAEMON_ENTRY_LOAD_CHECK: '1' }
      },
      {
        name: 'cli',
        args: ['--orca-internal-child', 'cli', '--version'],
        extraEnv: {},
        expectedStdout: rootPackageVersion
      },
      { name: 'version', args: ['--version'], extraEnv: {} }
    ]
    // Smallest process first: the daemon's few functions would otherwise be spread through the server's.
    const orderInputs = await recordServeOrder({
      slotSource,
      recordingBinary: stageBinPath,
      workDir: isolatedCwd,
      env,
      orderOutDir,
      signal
    })
    for (const probe of probes) {
      const orderOut = join(orderOutDir, `${probe.name}.order`)
      orderInputs.push(orderOut)
      const stdout = await runStep(stageBinPath, probe.args, {
        cwd: isolatedCwd,
        env: { ...env, ...probe.extraEnv, BUN_AOT_ORDER_OUT: orderOut },
        signal
      })
      if (probe.expectedStdout && stdout !== probe.expectedStdout) {
        throw new Error(
          `[build-orcad-bun] --record-order probe ${probe.name} stdout mismatch: expected ${probe.expectedStdout}, got ${stdout}`
        )
      }
    }
    const missingOrders = orderInputs.filter(
      (file) => !existsSync(file) || !/^F\s/m.test(readFileSync(file, 'utf8'))
    )
    if (missingOrders.length > 0) {
      throw new Error(
        `--record-order expected recorded functions in all order files; missing/header-only: ${missingOrders.join(', ')}`
      )
    }
    signal.throwIfAborted()
    const summary = mergePortableAotOrderFiles(orderInputs, orderFilePath)
    console.log(
      `[build-orcad-bun] Recorded portable AOT order profile ${orderFilePath} (${summary.lineCount} lines, ${summary.moduleCount} modules, ${summary.functionCount} functions)`
    )
  } finally {
    await killRecordingProcesses(isolatedCwd)
    try {
      rmSync(isolatedCwd, { recursive: true, force: true })
    } catch {}
    try {
      rmSync(stageDir, { recursive: true, force: true })
    } catch {}
  }
}
