import { constants as fsConstants } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { appImageEphemeralRootOf } from '#shared/desktop-distribution/appimage/appimage-ephemeral-root'
import { isBunStandaloneRuntime } from '#shared/runtime/bun-compiled-executable'
import {
  isRunningAppImageGenerationReady,
  runningAppImageGeneration
} from '../../cli/appimage/appimage-running-generation'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot,
  resolveEntryScriptDir,
  type WorkerEntryLayout
} from '../../worker-threads/worker-thread-entry-path'

function binaryName(): string {
  return process.platform === 'win32' ? 'orca-terminal-host.exe' : 'orca-terminal-host'
}

function platformArchVariants(): string[] {
  const base = `${process.platform}-${process.arch}`
  if (process.platform === 'linux') {
    return [`${base}-glibc`, `${base}-musl`, base]
  }
  return [base]
}

function appImageGenerationHostPath(): string | null {
  const generation = process.platform === 'linux' ? runningAppImageGeneration() : null
  return generation && join(generation.rootPath, 'resources/bin', binaryName())
}

function everyHostCandidate(
  layout: WorkerEntryLayout = currentWorkerEntryLayout(__dirname)
): string[] {
  const binName = binaryName()
  const execDir = dirname(process.execPath)
  const scriptDir = resolveEntryScriptDir()
  const envBin = process.env.ORCA_TERMINAL_HOST_BIN?.trim()
  // Never resolve relative to process.cwd(): a cloned repo could plant native/orca-terminal-host/...
  const checkoutRoot = resolveDevCheckoutRoot(layout)
  const devCandidates = checkoutRoot
    ? [
        ...platformArchVariants().map((variant) =>
          join(checkoutRoot, 'native/orca-terminal-host/.build', variant, binName)
        ),
        join(checkoutRoot, 'native/orca-terminal-host/target/release', binName)
      ]
    : []

  const normalizedExecDir = execDir.replaceAll('\\', '/')
  const normalizedModuleDir = layout.moduleDir.replaceAll('\\', '/')
  // Never probe relative to /tmp (e.g. AppImage /tmp/.mount_*/orca -> /tmp/Resources/...).
  const macHelperBundleCandidates =
    process.platform === 'darwin' && normalizedExecDir.endsWith('/Contents/MacOS')
      ? [join(execDir, binName)]
      : []
  const appImageGenCandidates =
    process.platform === 'linux' && normalizedExecDir.endsWith('/resources/node-runtime/bin')
      ? [resolve(execDir, '../../bin', binName)]
      : []
  const moduleOutMainDir = normalizedModuleDir.endsWith('/out/main/chunks')
    ? dirname(layout.moduleDir)
    : normalizedModuleDir.endsWith('/out/main')
      ? layout.moduleDir
      : null
  const moduleRelativeCandidates = moduleOutMainDir
    ? [
        resolve(moduleOutMainDir, '../../bin', binName),
        resolve(moduleOutMainDir, '../../../bin', binName)
      ]
    : []

  const generationHost = appImageGenerationHostPath()
  const candidates = [
    ...(envBin && isAbsolute(envBin) ? [envBin] : []),
    ...(generationHost ? [generationHost] : []),
    ...(layout.resourcesPath ? [join(layout.resourcesPath, 'bin', binName)] : []),
    ...macHelperBundleCandidates,
    ...appImageGenCandidates,
    ...moduleRelativeCandidates,
    ...(scriptDir ? [join(scriptDir, 'bin', binName), join(scriptDir, binName)] : []),
    join(execDir, 'bin', binName),
    join(execDir, binName),
    ...devCandidates
  ]

  return [...new Set(candidates)]
}

const isInAppImageMount = (candidate: string): boolean =>
  process.platform === 'linux' && appImageEphemeralRootOf(candidate) !== null

/** A detached host outlives its daemon, so it must never run from a mount that goes away. */
export function rustPtyHostCandidates(layout?: WorkerEntryLayout): string[] {
  return everyHostCandidate(layout).filter((candidate) => !isInAppImageMount(candidate))
}

/** Only to copy from, never to run. */
export function rustPtyHostMountCandidates(layout?: WorkerEntryLayout): string[] {
  return everyHostCandidate(layout).filter(isInAppImageMount)
}

export function isRustPtyHostEnabled(): boolean {
  if (isBunStandaloneRuntime()) {
    return true
  }
  return process.env.ORCA_USE_RUST_PTY_HOST !== '0'
}

export async function resolveRustPtyHostBinaryCandidates(
  layout?: WorkerEntryLayout
): Promise<string[]> {
  if (!isRustPtyHostEnabled()) {
    return []
  }
  const mode = process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
  const generationHost = appImageGenerationHostPath()
  const found: string[] = []
  for (const candidate of rustPtyHostCandidates(layout)) {
    if (candidate === generationHost && !(await isRunningAppImageGenerationReady())) {
      continue
    }
    try {
      await access(candidate, mode)
      found.push(candidate)
    } catch {
      // Try next candidate.
    }
  }
  return found
}

const RUST_PTY_HOST_PROBE_TIMEOUT_MS = 5_000
const RUST_PTY_HOST_VERSION_PREFIX = 'orca-terminal-host '

// Spawn faults that say nothing about the binary itself.
const RUST_PTY_HOST_TRANSIENT_SPAWN_CODES = new Set([
  'EAGAIN',
  'EMFILE',
  'ENFILE',
  'ENOMEM',
  'ETXTBSY'
])

function isTransientSpawnFault(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    RUST_PTY_HOST_TRANSIENT_SPAWN_CODES.has(error.code)
  )
}

/** 'unanswered' established nothing (timeout, transient spawn fault); only 'failed' proves the binary unusable. */
export type RustPtyHostProbeOutcome = 'ready' | 'failed' | 'unanswered'

export async function probeRustPtyHostBinary(
  binaryPath: string,
  timeoutMs = RUST_PTY_HOST_PROBE_TIMEOUT_MS
): Promise<RustPtyHostProbeOutcome> {
  try {
    const result = await runProcess({
      program: binaryPath,
      args: ['--version'],
      timeoutMs,
      maxOutputBytes: 4096
    })
    if (result.timedOut) {
      return 'unanswered'
    }
    return result.code === 0 && result.stdout.trim().startsWith(RUST_PTY_HOST_VERSION_PREFIX)
      ? 'ready'
      : 'failed'
  } catch (error) {
    return isTransientSpawnFault(error) ? 'unanswered' : 'failed'
  }
}

export type RustPtyHostReadiness = 'ready' | 'unavailable' | 'unanswered'

export async function probeRustPtyHostReadiness(
  layout?: WorkerEntryLayout,
  options?: { timeoutMs?: number }
): Promise<RustPtyHostReadiness> {
  let unanswered = false
  for (const candidate of await resolveRustPtyHostBinaryCandidates(layout)) {
    const outcome = await probeRustPtyHostBinary(candidate, options?.timeoutMs)
    if (outcome === 'ready') {
      return 'ready'
    }
    unanswered ||= outcome === 'unanswered'
  }
  return unanswered ? 'unanswered' : 'unavailable'
}

export async function resolveRustPtyHostBinary(layout?: WorkerEntryLayout): Promise<string | null> {
  const candidates = await resolveRustPtyHostBinaryCandidates(layout)
  return candidates[0] ?? null
}
