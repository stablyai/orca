// Cheap install facts only: nothing here may import the archive, staging or updater graph.
import { access, constants, readFile, realpath, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import {
  ORCAD_REMOTE_DIRNAME,
  parseOrcadServerTarballManifest
} from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { ORCAD_ACTIVATION_FILENAME } from '../../managed-server/activation/orcad-activation-record'
import {
  ORCAD_ACTIVATION_TRANSACTION_DIRNAME,
  ORCAD_ACTIVATION_TRANSACTION_FILENAME
} from '../../managed-server/activation/orcad-activation-transaction'
import type { LinuxServerArch } from './orcad-release-source'

export function asLinuxServerArch(platform: NodeJS.Platform, arch: string): LinuxServerArch | null {
  if (platform !== 'linux') {
    return null
  }
  return arch === 'x64' || arch === 'arm64' ? arch : null
}

/** The slot store may not exist yet; its nearest existing ancestor decides. */
export async function probeOrcadRemoteStoreWritable(
  userDataPath: string,
  signal?: AbortSignal
): Promise<boolean> {
  let candidate = resolve(join(userDataPath, ORCAD_REMOTE_DIRNAME))
  for (;;) {
    signal?.throwIfAborted()
    try {
      await access(candidate, constants.W_OK)
      return true
    } catch (error) {
      if (
        typeof error !== 'object' ||
        error === null ||
        !('code' in error) ||
        error.code !== 'ENOENT'
      ) {
        return false
      }
      const parent = dirname(candidate)
      if (parent === candidate) {
        return false
      }
      candidate = parent
    }
  }
}

/** `standalone-bun` is a real install that only updates by hand; `none` is not a standalone install. */
export type StandaloneOrcadInstallKind =
  | 'node-tarball'
  | 'activated-slot'
  | 'standalone-bun'
  | 'none'

export async function classifyStandaloneOrcadInstall(
  installRoot: string,
  userDataPath: string
): Promise<StandaloneOrcadInstallKind> {
  const parentDir = dirname(resolve(installRoot))
  try {
    const manifest = parseOrcadServerTarballManifest(
      await readFile(join(parentDir, 'VERSION'), 'utf8')
    )
    if (manifest?.runtime === 'standalone-bun') {
      return 'standalone-bun'
    }
    if (manifest) {
      await stat(join(parentDir, 'bin', 'orca-ide'))
      return 'node-tarball'
    }
  } catch {
    // Not a base tarball; it may be a slot this profile activated.
  }
  const remoteRoot = resolve(join(userDataPath, ORCAD_REMOTE_DIRNAME))
  // The server resolves its own install root through links; the data root keeps its configured spelling.
  const real = (path: string): Promise<string> => realpath(path).catch(() => path)
  if ((await real(parentDir)) !== (await real(remoteRoot))) {
    return 'none'
  }
  // A first cutover boots the candidate before the activation record is committed.
  const markers = [
    join(remoteRoot, ORCAD_ACTIVATION_FILENAME),
    join(remoteRoot, ORCAD_ACTIVATION_TRANSACTION_DIRNAME, ORCAD_ACTIVATION_TRANSACTION_FILENAME)
  ]
  for (const marker of markers) {
    if (await stat(marker).catch(() => null)) {
      return 'activated-slot'
    }
  }
  return 'none'
}
