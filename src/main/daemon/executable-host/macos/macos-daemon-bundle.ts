import { constants } from 'node:fs'
import { access, mkdir, mkdtemp, realpath, rename, stat } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { DEFAULT_PROCESS_TIMEOUT_MS, type ProcessResult } from '@orca/process-host/process-spec'
import { cloneMacTree } from '../../../filesystem/macos-tree-clone'
import { rm } from '../../../filesystem/asar-transparent-fs'
import { buildOrcaInternalChildArgs } from '#shared/runtime/orcad-internal-child'
import { DAEMON_V8_FLAGS } from '../../launch/daemon-launched-child-spawn'
import { ensurePrivateDirAsync } from '../../endpoint/publication/daemon-private-file-modes'
import {
  inspectMacProcessCodeIdentity,
  inspectOwnMacCodeIdentityPatiently,
  MacCheckTimeoutError,
  type PatientProbe
} from './daemon-mac-code-identity'
import { withMacBundlePublishLock } from './macos-bundle-publish-lock'

/** Both helpers share this name; only the Node one ships inside the app. */
export const MAC_TERMINAL_HOST_BUNDLE = 'Orca Agents.app'
export const MAC_TERMINAL_HOST_EXECUTABLE = 'Orca Agents'
export const MAC_DAEMON_COPY_PREFIX = 'terminal-host-'

export type MacDaemonRuntime = 'node' | 'bun-jit'

export type MacDaemonBundle = {
  runtime: MacDaemonRuntime
  directory: string
  execPath: string
  /** What the executable needs beside it before it can serve a terminal. */
  requiredPath: string
  /** Arguments that select the daemon, before the daemon's own. */
  entryArgs: string[]
  /** An earlier launch or task already copied and verified it. */
  reused?: true
}

type DaemonEntryFileName = 'daemon-entry.js' | 'daemon-relay-entry.js'

/** Keep signed copies outside paths replaced by the updater. */
export function getMacDaemonBundleRoot(userDataPath: string): string {
  return join(userDataPath, 'daemon-host', 'macos')
}

/** .noindex suppresses Spotlight indexing; direct execution can still register with LaunchServices. */
export function macDaemonCopyBundlePath(directory: string): string {
  return join(directory, 'app.noindex', MAC_TERMINAL_HOST_BUNDLE)
}

export function describeMacDaemonCopy(
  directory: string,
  runtime: MacDaemonRuntime,
  entryFileName: DaemonEntryFileName = 'daemon-entry.js'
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

// A version can have two helpers, so a collection keeping one must not delete the other mid-launch.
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
  const copy = describeMacDaemonCopy(directory, runtime)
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
  if (process.type === 'utility') {
    // Electron runs the core from a helper nested inside the signed app.
    const app = resolve(bundle, '..', '..', '..')
    if (!app.endsWith('.app') || dirname(bundle) !== join(app, 'Contents', 'Frameworks')) {
      throw new Error('The running macOS helper is not inside an app bundle')
    }
    return app
  }
  return bundle
}

async function runCodesign(
  args: string[],
  signal: AbortSignal,
  timeoutMs: number,
  maxOutputBytes: number
): Promise<ProcessResult> {
  const startedAt = Date.now()
  const result = await runProcess({
    program: '/usr/bin/codesign',
    args,
    timeoutMs,
    maxOutputBytes,
    signal
  })
  signal.throwIfAborted()
  const elapsed = `after ${Date.now() - startedAt} ms`
  if (result.timedOut) {
    throw new MacCheckTimeoutError(
      `codesign ${args[0]} timed out ${elapsed} (limit ${timeoutMs} ms)`
    )
  }
  if (result.code === null) {
    throw new Error(`codesign ${args[0]} was stopped ${elapsed}`)
  }
  return result
}

// codesign display fields normally arrive on stderr.
async function readCodesignField(
  args: string[],
  prefix: string,
  signal: AbortSignal,
  timeoutMs = 5_000
): Promise<string> {
  const result = await runCodesign(args, signal, timeoutMs, 64 * 1024)
  const line = `${result.stderr}\n${result.stdout}`
    .split(/\r?\n/)
    .find((candidate) => candidate.startsWith(prefix))
  if (result.code !== 0 || result.outputTruncated || !line) {
    throw new Error(`Could not read ${prefix.trim()} from codesign`)
  }
  return line.slice(prefix.length)
}

export class MacDaemonSignatureError extends Error {}

export async function resolveRunningMacAppBundle(patient?: PatientProbe): Promise<string> {
  // After an update, process.execPath may name the new bundle instead of the running one.
  const running = await (patient
    ? inspectOwnMacCodeIdentityPatiently(patient)
    : inspectMacProcessCodeIdentity(process.pid))
  if (!running.executablePath) {
    throw new Error('Could not resolve the running macOS app bundle')
  }
  return realpath(appBundleForMainExecutable(running.executablePath))
}

export async function readMacBundleCdHash(
  bundle: string,
  signal: AbortSignal,
  timeoutMs?: number
): Promise<string> {
  const cdhash = await readCodesignField(['-dvvv', bundle], 'CDHash=', signal, timeoutMs)
  if (!/^[0-9a-f]{40,64}$/.test(cdhash)) {
    throw new Error('The macOS terminal host has an unexpected CDHash')
  }
  return cdhash
}

/** Matching the running app’s designated requirement preserves its privacy grants. */
export async function verifyMacDaemonCopy(
  bundle: string,
  appBundle: string,
  signal: AbortSignal,
  { notarized = false, timeoutMs }: { notarized?: boolean; timeoutMs?: number } = {}
): Promise<void> {
  const requirement = await readCodesignField(
    ['--display', '-r-', appBundle],
    'designated => ',
    signal,
    timeoutMs
  )
  // Only a Developer ID app can be notarized; a self-signed test build cannot.
  const demanded =
    notarized && requirement.includes('anchor apple generic')
      ? `(${requirement}) and notarized`
      : requirement
  const verified = await runCodesign(
    [
      '--verify',
      // Without it codesign accepts altered code in a download's nested programs.
      ...(notarized ? ['--deep'] : []),
      '--strict',
      '-R',
      `=${demanded}`,
      bundle
    ],
    signal,
    timeoutMs ?? DEFAULT_PROCESS_TIMEOUT_MS,
    8192
  )
  if (verified.code !== 0) {
    throw new MacDaemonSignatureError(
      `The macOS terminal host copy does not satisfy the app's signature (codesign exit ${verified.code})`
    )
  }
}

/** Moves a finished staging copy to its final name, unless another app instance was first. */
export async function publishMacDaemonCopy(
  root: string,
  staging: string,
  copy: MacDaemonBundle,
  signal: AbortSignal
): Promise<void> {
  await withMacBundlePublishLock(
    join(root, `${basename(copy.directory)}.lock`),
    signal,
    async (discard) => {
      if (await isCopyComplete(copy)) {
        return
      }
      const moveIntoPlace = (): Promise<void> =>
        rename(staging, copy.directory).catch(async (error: unknown) => {
          if (!(await isCopyComplete(copy))) {
            throw error
          }
        })
      await moveIntoPlace().catch(async (error: unknown) => {
        if (signal.aborted) {
          throw error
        }
        await discard(copy.directory).catch(() => {})
        await moveIntoPlace()
      })
    }
  )
}

export async function materializeMacDaemonBundle(
  root: string,
  signal: AbortSignal,
  entryFileName: DaemonEntryFileName = 'daemon-entry.js'
): Promise<MacDaemonBundle> {
  const appBundle = await resolveRunningMacAppBundle()
  const source = join(appBundle, 'Contents', 'Helpers', MAC_TERMINAL_HOST_BUNDLE)
  const name = `${MAC_DAEMON_COPY_PREFIX}${await readMacBundleCdHash(source, signal)}`
  const resolvedEntry =
    entryFileName !== 'daemon-entry.js'
      ? await access(join(source, 'Contents', 'Resources', 'daemon', 'out', 'main', entryFileName))
          .then(() => entryFileName)
          .catch(() => 'daemon-entry.js' as const)
      : entryFileName
  const copy = describeMacDaemonCopy(join(root, name), 'node', resolvedEntry)
  claimedCopies.add(copy.directory)
  // Only reuse a published copy when its executable and what it needs beside it are actually present.
  if (await isCopyComplete(copy)) {
    return { ...copy, reused: true }
  }
  await ensurePrivateDirAsync(root)
  // The PID keeps our collector from deleting an in-progress staging copy.
  const staging = await mkdtemp(join(root, `${name}.staging-${process.pid}-`))
  try {
    const stagedBundle = macDaemonCopyBundlePath(staging)
    await mkdir(dirname(stagedBundle))
    await cloneMacTree(source, stagedBundle, signal)
    await verifyMacDaemonCopy(stagedBundle, appBundle, signal)
    await publishMacDaemonCopy(root, staging, copy, signal)
    return copy
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}
