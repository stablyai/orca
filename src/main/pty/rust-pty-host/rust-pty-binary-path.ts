import { constants as fsConstants } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { isBunStandaloneRuntime } from '../../../shared/runtime/bun-compiled-executable'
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

export function rustPtyHostCandidates(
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
      ? [resolve(execDir, '../Resources/daemon/bin', binName)]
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

  const candidates = [
    ...(envBin && isAbsolute(envBin) ? [envBin] : []),
    ...(layout.resourcesPath
      ? [
          join(layout.resourcesPath, 'daemon', 'bin', binName),
          join(layout.resourcesPath, 'bin', binName)
        ]
      : []),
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

export function isRustPtyHostEnabled(experimentalSetting?: boolean): boolean {
  if (isBunStandaloneRuntime()) {
    return true
  }
  const env = process.env.ORCA_USE_RUST_PTY_HOST
  if (env === '1') {
    return true
  }
  if (env === '0') {
    return false
  }
  return experimentalSetting === true
}

export function isRustPtyHostDisabledByEnv(): boolean {
  return !isRustPtyHostEnabled()
}

export async function resolveRustPtyHostBinaryCandidates(
  layout?: WorkerEntryLayout,
  options?: { useRustPtyHost?: boolean }
): Promise<string[]> {
  if (!isRustPtyHostEnabled(options?.useRustPtyHost)) {
    return []
  }
  const mode = process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK
  const found: string[] = []
  for (const candidate of rustPtyHostCandidates(layout)) {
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
  options?: { useRustPtyHost?: boolean; timeoutMs?: number }
): Promise<RustPtyHostReadiness> {
  let unanswered = false
  for (const candidate of await resolveRustPtyHostBinaryCandidates(layout, options)) {
    const outcome = await probeRustPtyHostBinary(candidate, options?.timeoutMs)
    if (outcome === 'ready') {
      return 'ready'
    }
    unanswered ||= outcome === 'unanswered'
  }
  return unanswered ? 'unanswered' : 'unavailable'
}

export async function resolveRustPtyHostBinary(
  layout?: WorkerEntryLayout,
  options?: { useRustPtyHost?: boolean }
): Promise<string | null> {
  const candidates = await resolveRustPtyHostBinaryCandidates(layout, options)
  return candidates[0] ?? null
}
