import { mkdir, readFile } from 'node:fs/promises'
import { delimiter, join } from 'node:path'
import { durableWriteTempPath, writeFileDurable } from '../../filesystem/durable-file-write'
import { lstatIfPresent } from '../../filesystem/merged-directory-link'
import { profileDirectoryIdentity } from './antigravity-profile-paths'

const shim = `#!/bin/sh
exec "\${ORCA_AGY_LAUNCHER:-$ORCA_CLI_COMMAND}" __agy-profile current "$@"
`

// A worker may launch agy without loading any interactive shell functions.
export async function pinAgyWorkerPath(env: Record<string, string>, binary: string) {
  env.ORCA_AGY_BINARY = binary
  if (process.platform === 'win32') {
    return
  }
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
  delete env.ORCA_AGY_LAUNCHER
  env.AGY_UNIFIED_LOGIN = String(launch.unified)
  await pinAgyWorkerPath(env, launch.command)
}
