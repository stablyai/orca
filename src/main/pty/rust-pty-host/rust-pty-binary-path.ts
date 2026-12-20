import { constants as fsConstants } from 'node:fs'
import { access } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { isBunStandaloneRuntime } from '../../../shared/runtime/bun-compiled-executable'
import { appImageEphemeralRootOf } from '../../../shared/desktop-distribution/appimage/appimage-ephemeral-root'
import {
  appImageExtractedResourcesPath,
  isAppImageExtractionCompleteAsync,
  readAppImageExtractedVersionAsync,
  resolveAppImageExtractedRootAsync
} from '../../cli/appimage/appimage-extracted-resources'
import {
  currentWorkerEntryLayout,
  resolveDevCheckoutRoot,
  resolveEntryScriptDir,
  type WorkerEntryLayout
} from '../../worker-threads/worker-thread-entry-path'

/** Passed to AppImage mount daemons, whose APPDIR/APPIMAGE env is scrubbed. */
export const ORCA_APPIMAGE_SOURCE_PATH_ENV = 'ORCA_APPIMAGE_SOURCE_PATH'

function binaryName(): string {
  return process.platform === 'win32' ? 'orca-terminal-host.exe' : 'orca-terminal-host'
}

export type RustPtyHostAppImageContext = {
  candidates: string[]
  appImageContext: boolean
}

function linuxAppImageSourceContext(execPath: string): {
  sourcePath: string | null
  appImageContext: boolean
} {
  if (process.platform !== 'linux') {
    return { sourcePath: null, appImageContext: false }
  }
  const candidate =
    process.env[ORCA_APPIMAGE_SOURCE_PATH_ENV]?.trim() || process.env.APPIMAGE?.trim()
  const sourcePath = candidate && isAbsolute(candidate) ? candidate : null
  return {
    sourcePath,
    appImageContext: sourcePath !== null || appImageEphemeralRootOf(execPath) !== null
  }
}

async function resolveAppImageHostContext(
  execPath: string,
  binName: string
): Promise<RustPtyHostAppImageContext> {
  const { sourcePath, appImageContext } = linuxAppImageSourceContext(execPath)
  if (!sourcePath) {
    return { candidates: [], appImageContext }
  }
  const appVersion = process.env.ORCA_APP_VERSION?.trim()
  if (!appVersion) {
    return { candidates: [], appImageContext }
  }
  const root = await resolveAppImageExtractedRootAsync({ appImagePath: sourcePath })
  if (
    !root ||
    !(await isAppImageExtractionCompleteAsync(root)) ||
    (await readAppImageExtractedVersionAsync(root)) !== appVersion
  ) {
    return { candidates: [], appImageContext }
  }
  // A generation appears atomically once extracted; until then this path simply fails the X_OK probe.
  return {
    candidates: [join(appImageExtractedResourcesPath(root), 'bin', binName)],
    appImageContext
  }
}

function platformArchVariants(): string[] {
  const base = `${process.platform}-${process.arch}`
  if (process.platform === 'linux') {
    return [`${base}-glibc`, `${base}-musl`, base]
  }
  return [base]
}

export function rustPtyHostCandidates(
  layout: WorkerEntryLayout = currentWorkerEntryLayout(__dirname),
  appImageHost: RustPtyHostAppImageContext = {
    candidates: [],
    appImageContext: linuxAppImageSourceContext(process.execPath).appImageContext
  }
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

  const candidates = [
    ...(envBin && isAbsolute(envBin) ? [envBin] : []),
    ...appImageHost.candidates,
    ...(layout.resourcesPath ? [join(layout.resourcesPath, 'bin', binName)] : []),
    ...macHelperBundleCandidates,
    ...appImageGenCandidates,
    ...moduleRelativeCandidates,
    ...(scriptDir ? [join(scriptDir, 'bin', binName), join(scriptDir, binName)] : []),
    join(execDir, 'bin', binName),
    join(execDir, binName),
    ...devCandidates
  ]

  // A detached host outlives its daemon; one backed by an ephemeral AppImage path dies with it.
  return [...new Set(candidates)].filter(
    (candidate) => !appImageHost.appImageContext || appImageEphemeralRootOf(candidate) === null
  )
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
  const appImageHost = await resolveAppImageHostContext(process.execPath, binaryName())
  const found: string[] = []
  for (const candidate of rustPtyHostCandidates(layout, appImageHost)) {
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
