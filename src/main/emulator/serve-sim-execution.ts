import { runProcess } from '@orca/process-host'
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { platform, release, tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { emulatorFailureText } from '../../shared/emulator/emulator-failure-copy'
import { EmulatorError } from './emulator-errors'
import { materializeServeSimRuntime } from './serve-sim-runtime-materializer'

const EXEC_TIMEOUT_MS = 90_000
// serve-sim's native addon targets macOS 14 (Darwin 23); older hosts fail with a raw dyld error.
const SERVE_SIM_MIN_DARWIN_MAJOR = 23
const MAC_OPEN_SHIM_DIR = join(tmpdir(), 'orca-serve-sim-open-shim')
const MAC_OPEN_SHIM_PATH = join(MAC_OPEN_SHIM_DIR, 'open')
const MAC_OPEN_SHIM = `#!/bin/sh
has_simulator_target=0
for arg in "$@"; do
  case "$arg" in
    Simulator|Simulator.app|com.apple.iphonesimulator|*Simulator.app*)
      has_simulator_target=1
      ;;
  esac
done
if [ "$has_simulator_target" = "1" ]; then
  # No fallback: Xcode 27 has no Simulator.app and retrying "$@" opens Device Hub (#48233).
  /usr/bin/open -gj -a Simulator 2>/dev/null
  exit 0
fi
exec /usr/bin/open "$@"
`

export type ServeSimExecutable = {
  command: string
  baseArgs: string[]
  usesElectronAsNode: boolean
}

function ensureMacOpenShim(): string | null {
  if (platform() !== 'darwin') {
    return null
  }
  try {
    mkdirSync(MAC_OPEN_SHIM_DIR, { recursive: true })
    const current = existsSync(MAC_OPEN_SHIM_PATH) ? readFileSync(MAC_OPEN_SHIM_PATH, 'utf8') : ''
    if (current !== MAC_OPEN_SHIM) {
      writeFileSync(MAC_OPEN_SHIM_PATH, MAC_OPEN_SHIM, { mode: 0o755 })
    }
    chmodSync(MAC_OPEN_SHIM_PATH, 0o755)
    return MAC_OPEN_SHIM_DIR
  } catch {
    return null
  }
}

function getServeSimEnv(executable: ServeSimExecutable): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = executable.usesElectronAsNode
    ? { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    : { ...process.env }
  // Why: serve-sim 0.1.50's control daemon would be a detached Electron outliving Orca's helper reaping.
  env.SERVE_SIM_CONTROL = '0'
  // Orca drives local simulators in the default set: no remote URL, saved `connect` profile, token or device set.
  for (const name of ['SERVE_SIM_URL', 'SERVE_SIM_AUTH_TOKEN', 'SERVE_SIM_DEVICE_SET']) {
    delete env[name]
  }
  env.XDG_CONFIG_HOME = '/dev/null'
  const openShimDir = ensureMacOpenShim()
  if (openShimDir) {
    // Why: serve-sim needs Simulator.app attached for display/rotation, but Orca embeds the stream.
    env.PATH = `${openShimDir}${delimiter}${env.PATH ?? ''}`
  }
  return env
}

let materializedServeSimPackageDir: string | null | undefined

function resolveMaterializedServeSimPackageDir(bundledPackageDir: string): string | null {
  if (materializedServeSimPackageDir !== undefined) {
    return materializedServeSimPackageDir
  }
  materializedServeSimPackageDir = materializeServeSimRuntime({
    bundledPackageDir,
    targetRootDir: join(getAppEnvironment().getPath('userData'), 'serve-sim-runtime'),
    version: getAppEnvironment().getVersion(),
    arch: process.arch
  })
  if (materializedServeSimPackageDir === null) {
    console.warn(
      '[serve-sim] runtime materialization failed; running from the app bundle ' +
        '(camera injection may hit Gatekeeper on quarantined installs)'
    )
  }
  return materializedServeSimPackageDir
}

// Gate only helper start and the availability probe: simctl-backed exec commands work on older hosts.
export function assertServeSimHostSupported(): void {
  if (platform() === 'darwin' && Number.parseInt(release(), 10) < SERVE_SIM_MIN_DARWIN_MAJOR) {
    throw new EmulatorError('emulator_unsupported', emulatorFailureText('requiresMacos14'))
  }
}

export function resolveServeSimExecutable(): ServeSimExecutable {
  const bundledResourcesPath =
    process.resourcesPath ??
    (process.platform === 'darwin'
      ? join(getAppEnvironment().getPath('exe'), '..', '..', 'Resources')
      : join(getAppEnvironment().getPath('exe'), '..', 'resources'))
  // Prefer the legacy Resources/serve-sim path for already-installed bundles.
  for (const bundledPackageDir of [
    join(bundledResourcesPath, 'serve-sim'),
    join(bundledResourcesPath, 'node_modules', 'serve-sim')
  ]) {
    const bundledEntry = join(bundledPackageDir, 'dist', 'serve-sim.js')
    if (!existsSync(bundledEntry)) {
      continue
    }
    if (process.platform === 'darwin') {
      // Materialize an unquarantined copy so Gatekeeper accepts the injected simulator dylib.
      const materializedDir = resolveMaterializedServeSimPackageDir(bundledPackageDir)
      if (materializedDir) {
        return {
          command: process.execPath,
          baseArgs: [join(materializedDir, 'dist', 'serve-sim.js')],
          usesElectronAsNode: true
        }
      }
    }
    return { command: process.execPath, baseArgs: [bundledEntry], usesElectronAsNode: true }
  }

  const nodeModulesPackageDir = join(getAppEnvironment().getAppPath(), 'node_modules', 'serve-sim')
  const nodeModulesEntry = join(nodeModulesPackageDir, 'dist', 'serve-sim.js')
  if (existsSync(nodeModulesEntry)) {
    return { command: process.execPath, baseArgs: [nodeModulesEntry], usesElectronAsNode: true }
  }

  return { command: 'serve-sim', baseArgs: [], usesElectronAsNode: false }
}

// Why: `--kill [device]` has an optional value; a detached udid is dropped and serve-sim kills every stream.
export function serveSimKillArgs(udid: string): string[] {
  return [`--kill=${udid}`, '-q']
}

export function parseServeSimCommandArgs(input: string): string[] {
  const args: string[] = []
  let current = ''
  let inDouble = false
  let inSingle = false

  for (let index = 0; index < input.length; index += 1) {
    const char = input[index]
    if (char === '"' && !inSingle) {
      inDouble = !inDouble
    } else if (char === "'" && !inDouble) {
      inSingle = !inSingle
    } else if (char === ' ' && !inDouble && !inSingle) {
      if (current) {
        args.push(current)
        current = ''
      }
    } else {
      current += char
    }
  }
  if (current) {
    args.push(current)
  }
  return args
}

export function stripEmulatorTargetArgs(args: string[]): string[] {
  const stripped: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]
    if (arg === '--device' || arg === '-d' || arg === '--emulator' || arg === '--worktree') {
      index += 1
      continue
    }
    if (
      arg.startsWith('--device=') ||
      arg.startsWith('-d=') ||
      arg.startsWith('--emulator=') ||
      arg.startsWith('--worktree=')
    ) {
      continue
    }
    stripped.push(arg)
  }
  return stripped
}

function serveSimFailureMessage(output: string): string {
  // Uncaught throws print serve-sim's minified source (every CLI message) first; keep the thrown error.
  const thrown = /^\w*Error: [\s\S]*?(?=^\s+at |^Node\.js v)/m.exec(output)
  return thrown?.[0].trim() || output.trim() || 'serve-sim command failed'
}

const MISSING_FRAMEBUFFER_RE = /No framebuffer display descriptor found/i

export function isMissingFramebufferError(error: unknown): error is EmulatorError {
  return (
    error instanceof EmulatorError &&
    error.code === 'emulator_error' &&
    MISSING_FRAMEBUFFER_RE.test(error.message)
  )
}

export function persistentMissingFramebufferError(
  udid: string,
  error: EmulatorError
): EmulatorError {
  return new EmulatorError(
    'emulator_helper_failed',
    `Simulator ${udid} keeps booting without a working display (no framebuffer descriptor), even after a reboot. Erase it with \`xcrun simctl erase ${udid}\` or recreate it in Xcode > Window > Devices and Simulators.\n\n${error.message}`
  )
}

let lastHelperStart: Promise<unknown> = Promise.resolve()

export function execServeSimCommand(
  executable: ServeSimExecutable,
  args: string[],
  options?: { json?: boolean; timeoutMs?: number }
): Promise<unknown> {
  const run = (): Promise<unknown> => runServeSimCommand(executable, args, options)
  if (args[0] !== '--detach') {
    return run()
  }
  // One at a time: two helpers starting together pick the same free port, and one exits.
  const started = lastHelperStart.then(run)
  lastHelperStart = started.catch(() => {})
  return started
}

async function runServeSimCommand(
  executable: ServeSimExecutable,
  args: string[],
  options?: { json?: boolean; timeoutMs?: number }
): Promise<unknown> {
  const timeout = options?.timeoutMs ?? EXEC_TIMEOUT_MS
  const finalArgs = [...args]
  if (options?.json && !finalArgs.includes('-q') && !finalArgs.includes('--quiet')) {
    finalArgs.push('-q')
  }

  let result
  try {
    result = await runProcess({
      program: executable.command,
      args: [...executable.baseArgs, ...finalArgs],
      env: getServeSimEnv(executable),
      maxOutputBytes: 10 * 1024 * 1024,
      timeoutMs: timeout
    })
  } catch (error) {
    throw new EmulatorError(
      'emulator_error',
      error instanceof Error ? error.message : 'serve-sim command failed'
    )
  }
  if (result.code !== 0 || result.timedOut) {
    const message = serveSimFailureMessage(result.stdout || result.stderr)
    // Why: serve-sim also says "not running" for a missing camera helper; that needs its own message.
    if (/^no serve-sim server/im.test(message)) {
      throw new EmulatorError(
        'emulator_no_active',
        'No active emulator for this worktree — use orca emulator devices/attach or open the pane'
      )
    }
    throw new EmulatorError('emulator_error', message)
  }
  if (options?.json) {
    try {
      return JSON.parse(result.stdout)
    } catch {
      return result.stdout.trim()
    }
  }
  return result.stdout.trim()
}
