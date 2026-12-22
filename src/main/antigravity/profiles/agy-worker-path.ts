import { access, constants, mkdir, readFile, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { profileDirectoryIdentity } from './antigravity-profile-paths'

const shim = `#!/bin/sh
exec "\${ORCA_AGY_LAUNCHER:-$ORCA_CLI_COMMAND}" __agy-profile current "$@"
`

export async function usableAgyLauncher(path: string | null | undefined) {
  if (!path || !isAbsolute(path) || /\.(cmd|bat)$/i.test(path)) {
    return undefined
  }
  try {
    await access(path, constants.X_OK)
    return (await stat(path)).isFile() ? path : undefined
  } catch {
    return undefined
  }
}

// A worker may launch agy without loading any interactive shell functions.
export async function pinAgyWorkerPath(
  env: Record<string, string>,
  binary: string,
  platform = process.platform,
  source: 'direct' | 'structured' = 'direct'
) {
  if (platform === 'win32') {
    throw new Error('Managed agy workers cannot intercept agy.exe on Windows.')
  }
  if (source === 'direct') {
    const launcher =
      (await usableAgyLauncher(env.ORCA_AGY_LAUNCHER)) ??
      (await usableAgyLauncher(env.ORCA_CLI_COMMAND))
    if (!launcher) {
      throw new Error('Managed agy requires an executable Orca launcher.')
    }
    env.ORCA_AGY_LAUNCHER = launcher
  }
  env.ORCA_AGY_BINARY = binary
  const dir = join(env.ORCA_AGY_USER_DATA, 'agy-worker-bin-v1')
  if (dir.includes(delimiter)) {
    throw new Error('Cannot add the agy worker launcher to PATH.')
  }
  await mkdir(dir, { recursive: true, mode: 0o700 })
  await profileDirectoryIdentity(dir)
  const file = join(dir, 'agy')
  const existing = await lstatIfPresent(file)
  if (
    existing &&
    (!existing.isFile() ||
      existing.nlink !== 1n ||
      existing.size !== BigInt(Buffer.byteLength(shim)) ||
      (existing.mode & 0o777n) !== 0o700n ||
      (await readFile(file, 'utf8')) !== shim)
  ) {
    throw new Error('Unexpected agy worker launcher.')
  }
  if (!existing) {
    await writeFileDurable(durableWriteTempPath(file), file, shim, 0o700)
  }
  const path = (env.PATH ?? '').split(delimiter).filter((entry) => entry && entry !== dir)
  env.PATH = [dir, ...path].join(delimiter)
}

export async function pinAgyAcpWorker(
  env: Record<string, string>,
  launch: { command: string; unified?: boolean },
  data: string | null
) {
  if (env.ORCA_AGY_USER_DATA !== data || launch.unified === undefined) {
    throw new Error('Invalid managed agy launch.')
  }
  env.AGY_UNIFIED_LOGIN = String(launch.unified)
  // Structured sessions seal ORCA_CLI_COMMAND after resolving the provider.
  await pinAgyWorkerPath(env, launch.command, process.platform, 'structured')
}
