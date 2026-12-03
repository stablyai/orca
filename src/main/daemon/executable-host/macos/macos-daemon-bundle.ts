import { existsSync } from 'node:fs'
import { access, mkdir, mkdtemp, realpath, rename } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { runProcess } from '@orca/process-host'
import { cloneMacTree } from '../../../filesystem/macos-tree-clone'
import { rm } from '../../../filesystem/asar-transparent-fs'
import { ensurePrivateDir } from '../../endpoint/publication/daemon-private-file-modes'
import { inspectMacProcessCodeIdentity } from './daemon-mac-code-identity'

/** Plain Node helper packaged by config/scripts/macos/terminal-host-bundle/macos-terminal-host-bundle.cjs. */
export const MAC_TERMINAL_HOST_BUNDLE = 'Orca Agents.app'
export const MAC_TERMINAL_HOST_EXECUTABLE = 'Orca Agents'
export const MAC_DAEMON_COPY_PREFIX = 'terminal-host-'
/** Rust helper packaged by config/scripts/macos/terminal-host-bundle/macos-rust-terminal-host-bundle.cjs. */
export const MAC_RUST_TERMINAL_HOST_BUNDLE = 'Orca Terminal Host.app'
export const MAC_RUST_TERMINAL_HOST_EXECUTABLE = 'Orca Terminal Host'
export const MAC_RUST_DAEMON_COPY_PREFIX = 'rust-terminal-host-'

export type MacDaemonBundle = {
  directory: string
  execPath: string
  entryPath: string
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
  entryFileName: 'daemon-entry.js' | 'daemon-relay-entry.js' = 'daemon-entry.js'
): MacDaemonBundle {
  const contents = join(macDaemonCopyBundlePath(directory), 'Contents')
  return {
    directory,
    execPath: join(contents, 'MacOS', MAC_TERMINAL_HOST_EXECUTABLE),
    entryPath: join(contents, 'Resources', 'daemon', 'out', 'main', entryFileName)
  }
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

export async function materializeMacDaemonBundle(
  root: string,
  signal: AbortSignal,
  entryFileName?: 'daemon-entry.js' | 'daemon-relay-entry.js'
): Promise<MacDaemonBundle> {
  // After an update, process.execPath may name the new bundle instead of the running one.
  const running = await inspectMacProcessCodeIdentity(process.pid)
  if (!running.executablePath) {
    throw new Error('Could not resolve the running macOS app bundle')
  }
  const appBundle = await realpath(appBundleForMainExecutable(running.executablePath))
  const source = join(appBundle, 'Contents', 'Helpers', MAC_TERMINAL_HOST_BUNDLE)
  const cdhash = await readCodesignField(['-dvvv', source], 'CDHash=', signal)
  if (!/^[0-9a-f]{40,64}$/.test(cdhash)) {
    throw new Error('The macOS terminal host has an unexpected CDHash')
  }
  const name = `${MAC_DAEMON_COPY_PREFIX}${cdhash}`
  const resolvedEntry =
    entryFileName && entryFileName !== 'daemon-entry.js'
      ? await access(join(source, 'Contents', 'Resources', 'daemon', 'out', 'main', entryFileName))
          .then(() => entryFileName)
          .catch(() => 'daemon-entry.js' as const)
      : 'daemon-entry.js'
  const copy = describeCopy(join(root, name), resolvedEntry)
  // Only verified copies are published, so later launches can reuse them without re-verification.
  if (existsSync(copy.directory)) {
    return copy
  }
  ensurePrivateDir(root)
  // The PID keeps our collector from deleting an in-progress staging copy.
  const staging = await mkdtemp(join(root, `${name}.staging-${process.pid}-`))
  try {
    const stagedBundle = macDaemonCopyBundlePath(staging)
    await mkdir(dirname(stagedBundle))
    await cloneMacTree(source, stagedBundle, signal)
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
    if (verified.code !== 0 || verified.timedOut) {
      throw new Error("The macOS terminal host copy does not satisfy the app's signature")
    }
    await rename(staging, copy.directory).catch((error: unknown) => {
      // A competing publisher verified the same helper before publishing.
      if (!existsSync(copy.directory)) {
        throw error
      }
    })
    return copy
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}

export type MacRustDaemonBundle = {
  directory: string
  execPath: string
}

/** Packaged macOS Electron must run the signed `Orca Terminal Host.app` for stable TCC attribution;
 * the standalone Bun orcad runs outside any .app bundle and ships `bin/orca-terminal-host` beside its executable. */
export function requiresMacSignedTerminalHostBundle(input: {
  platform: NodeJS.Platform
  terminalHostBinOverride: string | undefined
  bunCompiledExecutable: boolean
  packaged: boolean
}): boolean {
  return (
    input.platform === 'darwin' &&
    !input.terminalHostBinOverride &&
    !input.bunCompiledExecutable &&
    input.packaged
  )
}

/** Clones and verifies `Orca Terminal Host.app` against the running app's designated requirement so launchd preserves Orca's TCC grants. */
export async function materializeMacRustDaemonBundle(
  root: string,
  signal: AbortSignal
): Promise<MacRustDaemonBundle> {
  const running = await inspectMacProcessCodeIdentity(process.pid)
  if (!running.executablePath) {
    throw new Error('Could not resolve the running macOS app bundle')
  }
  const appBundle = await realpath(appBundleForMainExecutable(running.executablePath))
  const source = join(appBundle, 'Contents', 'Helpers', MAC_RUST_TERMINAL_HOST_BUNDLE)
  const cdhash = await readCodesignField(['-dvvv', source], 'CDHash=', signal)
  if (!/^[0-9a-f]{40,64}$/.test(cdhash)) {
    throw new Error('The macOS Rust terminal host has an unexpected CDHash')
  }
  const name = `${MAC_RUST_DAEMON_COPY_PREFIX}${cdhash}`
  const directory = join(root, name)
  const execPath = join(
    directory,
    'app.noindex',
    MAC_RUST_TERMINAL_HOST_BUNDLE,
    'Contents',
    'MacOS',
    MAC_RUST_TERMINAL_HOST_EXECUTABLE
  )
  const pathExists = (p: string): Promise<boolean> =>
    access(p).then(
      () => true,
      () => false
    )
  if (await pathExists(directory)) {
    return { directory, execPath }
  }
  await mkdir(root, { recursive: true, mode: 0o700 })
  const staging = await mkdtemp(join(root, `${name}.staging-${process.pid}-`))
  try {
    const stagedBundle = join(staging, 'app.noindex', MAC_RUST_TERMINAL_HOST_BUNDLE)
    await mkdir(dirname(stagedBundle))
    await cloneMacTree(source, stagedBundle, signal)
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
    if (verified.code !== 0 || verified.timedOut) {
      throw new Error("The macOS Rust terminal host copy does not satisfy the app's signature")
    }
    await rename(staging, directory).catch(async (error: unknown) => {
      if (!(await pathExists(directory))) {
        throw error
      }
    })
    return { directory, execPath }
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}
