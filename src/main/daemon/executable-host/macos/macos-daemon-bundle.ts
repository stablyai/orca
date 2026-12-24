import { constants } from 'node:fs'
import { access, mkdir, mkdtemp, realpath, rename, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { cloneMacTree } from '../../../filesystem/macos-tree-clone'
import { rm } from '../../../filesystem/asar-transparent-fs'
import {
  DAEMON_JIT_RUNTIME_NAME,
  resolveDaemonJitRuntimePath
} from '../../../../shared/runtime/desktop-bun-aot-runtime'
import { buildOrcaInternalChildArgs } from '../../../../shared/runtime/orcad-internal-child'
import { DAEMON_V8_FLAGS } from '../../launch/daemon-launched-child-spawn'
import { ensurePrivateDirAsync } from '../../endpoint/publication/daemon-private-file-modes'
import { inspectMacProcessCodeIdentity } from './daemon-mac-code-identity'
import { withMacBundlePublishLock } from './macos-bundle-publish-lock'

/** Both helpers share this name; config/scripts/macos/terminal-host-bundle/ packages them. */
export const MAC_TERMINAL_HOST_BUNDLE = 'Orca Agents.app'
export const MAC_TERMINAL_HOST_EXECUTABLE = 'Orca Agents'
export const MAC_DAEMON_COPY_PREFIX = 'terminal-host-'
/** Runs in the background, so a slow Mac may take its time. */
const BUN_SELF_CHECK_TIMEOUT_MS = 30_000

export type MacDaemonRuntime = 'node' | 'bun-jit'

export type MacDaemonBundle = {
  runtime: MacDaemonRuntime
  directory: string
  execPath: string
  /** What the executable needs beside it before it can serve a terminal. */
  requiredPath: string
  /** Arguments that select the daemon, before the daemon's own. */
  entryArgs: string[]
}

type DaemonEntryFileName = 'daemon-entry.js' | 'daemon-relay-entry.js'

/** Where packaging puts each helper; the Bun one is the installer's only copy of that runtime. */
const HELPER_PARENT: Record<MacDaemonRuntime, readonly string[]> = {
  node: ['Helpers'],
  'bun-jit': ['Resources', 'runtime', 'bun-aot']
}

/** True only for the signed runtime shipped in this app; a downloaded one has no app identity. */
export function isMacBunDaemonBundled(): boolean {
  return (
    Boolean(process.resourcesPath) &&
    resolveDaemonJitRuntimePath() ===
      join(process.resourcesPath, 'runtime', 'bun-aot', DAEMON_JIT_RUNTIME_NAME)
  )
}

export function installedBunDaemonExecutable(): string {
  const directory = join(process.resourcesPath, 'runtime', 'bun-aot', MAC_TERMINAL_HOST_BUNDLE)
  return join(directory, 'Contents', 'MacOS', MAC_TERMINAL_HOST_EXECUTABLE)
}

/** Keep signed copies outside paths replaced by the updater. */
export function getMacDaemonBundleRoot(userDataPath: string): string {
  return join(userDataPath, 'daemon-host', 'macos')
}

/** .noindex suppresses Spotlight indexing; direct execution can still register with LaunchServices. */
export function macDaemonCopyBundlePath(directory: string): string {
  return join(directory, 'app.noindex', MAC_TERMINAL_HOST_BUNDLE)
}

function describeCopy(
  directory: string,
  runtime: MacDaemonRuntime,
  entryFileName: DaemonEntryFileName
): MacDaemonBundle {
  const contents = join(macDaemonCopyBundlePath(directory), 'Contents')
  const execPath = join(contents, 'MacOS', MAC_TERMINAL_HOST_EXECUTABLE)
  if (runtime === 'bun-jit') {
    return {
      runtime,
      directory,
      execPath,
      requiredPath: join(contents, 'MacOS', 'orca-terminal-host'),
      entryArgs: buildOrcaInternalChildArgs('daemon-entry')
    }
  }
  const entryPath = join(contents, 'Resources', 'daemon', 'out', 'main', entryFileName)
  return {
    runtime,
    directory,
    execPath,
    requiredPath: entryPath,
    entryArgs: [...DAEMON_V8_FLAGS, entryPath]
  }
}

// Each app version ships two helpers, so a collection keeping one must not delete the other mid-launch.
const claimedCopies = new Set<string>()

export function isMacDaemonCopyClaimed(directory: string): boolean {
  return claimedCopies.has(directory)
}

export function releaseMacDaemonCopy(directory: string): void {
  claimedCopies.delete(directory)
}

async function isReadableFile(path: string, mode: number): Promise<boolean> {
  const [reachable, regular] = await Promise.all([
    access(path, mode).then(
      () => true,
      () => false
    ),
    stat(path).then(
      (st) => st.isFile(),
      () => false
    )
  ])
  return reachable && regular
}

async function isCopyComplete(copy: MacDaemonBundle): Promise<boolean> {
  const [execOk, requiredOk] = await Promise.all([
    isReadableFile(copy.execPath, constants.X_OK),
    isReadableFile(copy.requiredPath, constants.R_OK)
  ])
  return execOk && requiredOk
}

export async function claimReadyMacDaemonCopy(
  directory: string,
  runtime: MacDaemonRuntime
): Promise<MacDaemonBundle | null> {
  const copy = describeCopy(directory, runtime, 'daemon-entry.js')
  if (!(await isCopyComplete(copy))) {
    return null
  }
  claimedCopies.add(directory)
  return copy
}

function appBundleForMainExecutable(executable: string): string {
  const bundle = resolve(dirname(executable), '..', '..')
  if (
    !isAbsolute(executable) ||
    !bundle.endsWith('.app') ||
    dirname(executable) !== join(bundle, 'Contents', 'MacOS')
  ) {
    throw new Error('The running macOS process is not an app bundle executable')
  }
  return bundle
}

// codesign display fields normally arrive on stderr.
async function readCodesignField(
  args: string[],
  prefix: string,
  signal: AbortSignal
): Promise<string> {
  const result = await runProcess({
    program: '/usr/bin/codesign',
    args,
    timeoutMs: 5_000,
    maxOutputBytes: 64 * 1024,
    signal
  })
  const line = `${result.stderr}\n${result.stdout}`
    .split(/\r?\n/)
    .find((candidate) => candidate.startsWith(prefix))
  if (result.code !== 0 || result.timedOut || result.outputTruncated || !line) {
    throw new Error(`Could not read ${prefix.trim()} from codesign`)
  }
  return line.slice(prefix.length)
}

/** macOS scans new code on its first run; inside the daemon that delay skews its recorded start time. */
async function absorbFirstRunScan(execPath: string, signal: AbortSignal): Promise<void> {
  await runProcess({
    program: execPath,
    args: ['--version'],
    timeoutMs: 5_000,
    maxOutputBytes: 8192,
    signal
  }).catch(() => {})
}

export class MacDaemonSelfCheckError extends Error {}

/** Loads the daemon without starting it, so a binary that crashes or hangs never reaches launchd. */
async function checkBunDaemonLoads(execPath: string, signal: AbortSignal): Promise<void> {
  const env: NodeJS.ProcessEnv = { ...process.env, ORCA_DAEMON_ENTRY_LOAD_CHECK: '1' }
  delete env.BUN_BE_BUN
  const result = await runProcess({
    program: execPath,
    args: buildOrcaInternalChildArgs('daemon-entry'),
    env,
    timeoutMs: BUN_SELF_CHECK_TIMEOUT_MS,
    maxOutputBytes: 8192,
    signal
  })
  signal.throwIfAborted()
  if (result.code !== 0 || result.timedOut) {
    throw new MacDaemonSelfCheckError(
      `The Bun terminal host failed its self-check (${result.timedOut ? 'no answer' : `exit ${result.code}`}): ${result.stderr.slice(-500)}`
    )
  }
}

export async function materializeMacDaemonBundle(
  root: string,
  signal: AbortSignal,
  entryFileName: DaemonEntryFileName = 'daemon-entry.js',
  runtime: MacDaemonRuntime = 'node'
): Promise<MacDaemonBundle> {
  // After an update, process.execPath may name the new bundle instead of the running one.
  const running = await inspectMacProcessCodeIdentity(process.pid)
  if (!running.executablePath) {
    throw new Error('Could not resolve the running macOS app bundle')
  }
  const appBundle = await realpath(appBundleForMainExecutable(running.executablePath))
  const source = join(appBundle, 'Contents', ...HELPER_PARENT[runtime], MAC_TERMINAL_HOST_BUNDLE)
  const cdhash = await readCodesignField(['-dvvv', source], 'CDHash=', signal)
  if (!/^[0-9a-f]{40,64}$/.test(cdhash)) {
    throw new Error('The macOS terminal host has an unexpected CDHash')
  }
  const name = `${MAC_DAEMON_COPY_PREFIX}${cdhash}`
  const resolvedEntry =
    runtime === 'node' && entryFileName !== 'daemon-entry.js'
      ? await access(join(source, 'Contents', 'Resources', 'daemon', 'out', 'main', entryFileName))
          .then(() => entryFileName)
          .catch(() => 'daemon-entry.js' as const)
      : entryFileName
  const copy = describeCopy(join(root, name), runtime, resolvedEntry)
  claimedCopies.add(copy.directory)
  const isCopyReady = (): Promise<boolean> => isCopyComplete(copy)
  // Only reuse a published copy when its executable and what it needs beside it are actually present.
  if (await isCopyReady()) {
    return copy
  }
  await ensurePrivateDirAsync(root)
  // The PID keeps our collector from deleting an in-progress staging copy.
  const staging = await mkdtemp(join(root, `${name}.staging-${process.pid}-`))
  const stagedExecPath = describeCopy(staging, runtime, resolvedEntry).execPath
  let bunCheck: Promise<void> | undefined
  try {
    const stagedBundle = macDaemonCopyBundlePath(staging)
    await mkdir(dirname(stagedBundle))
    await cloneMacTree(source, stagedBundle, signal)
    // Its app signature covers the source, and the check below still decides whether the copy is used.
    bunCheck = runtime === 'bun-jit' ? checkBunDaemonLoads(stagedExecPath, signal) : undefined
    bunCheck?.catch(() => {})
    // Matching the running app’s designated requirement preserves its privacy grants.
    const requirement = await readCodesignField(
      ['--display', '-r-', appBundle],
      'designated => ',
      signal
    )
    const verified = await runProcess({
      program: '/usr/bin/codesign',
      args: ['--verify', '--strict', '-R', `=${requirement}`, stagedBundle],
      maxOutputBytes: 8192,
      signal
    })
    signal.throwIfAborted()
    if (verified.code !== 0 || verified.timedOut) {
      throw new Error("The macOS terminal host copy does not satisfy the app's signature")
    }
    await (bunCheck ?? absorbFirstRunScan(stagedExecPath, signal))
    signal.throwIfAborted()
    await withMacBundlePublishLock(join(root, `${name}.lock`), signal, async () => {
      if (await isCopyReady()) {
        return
      }
      await rename(staging, copy.directory).catch(async (error: unknown) => {
        if (await isCopyReady()) {
          return
        }
        if (signal.aborted) {
          throw error
        }
        await rm(copy.directory, { recursive: true, force: true }).catch(() => {})
        await rename(staging, copy.directory)
      })
    })
    return copy
  } finally {
    await bunCheck?.catch(() => {})
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}
