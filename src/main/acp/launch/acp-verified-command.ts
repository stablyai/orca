import { homedir } from 'node:os'
import { delimiter, isAbsolute, posix, win32 } from 'node:path'
import { resolveCliCommandCandidatesAsync } from '../../../shared/shell/command-resolution/node-cli-command-async-resolution'
import {
  normalizePathEntry,
  pathEnvRelativeTo
} from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import {
  isUnderWindowsDriveMount,
  readGuestWindowsDriveMountsAsync,
  withoutWindowsDriveMountDirs
} from '../../wsl/filesystem/wsl-guest-windows-drive-path'

export type AcpCommandCandidateVerifier = (input: {
  candidatePath: string
  env: Readonly<Record<string, string>>
  signal?: AbortSignal
}) => Promise<boolean>

export type VerifiedCliCommandOptions = {
  pathEnv?: string | null
  homePath?: string
  env: Readonly<Record<string, string>>
  verify: AcpCommandCandidateVerifier
  signal?: AbortSignal
  mounts?: readonly string[]
  includeInstallDirectories?: boolean
}

function candidateKey(candidatePath: string): string {
  return process.platform === 'win32' ? candidatePath.toLowerCase() : candidatePath
}

async function firstVerifiedCandidate(
  candidates: readonly string[],
  tried: Set<string>,
  env: Readonly<Record<string, string>>,
  verify: AcpCommandCandidateVerifier,
  signal?: AbortSignal
): Promise<string | null> {
  for (const candidatePath of candidates) {
    signal?.throwIfAborted()
    const key = candidateKey(candidatePath)
    if (tried.has(key)) {
      continue
    }
    tried.add(key)
    if (!isAbsolute(candidatePath)) {
      continue
    }
    if (await verify({ candidatePath, env, ...(signal ? { signal } : {}) })) {
      return candidatePath
    }
  }
  return null
}

/** Searches PATH first and install directories second, skipping colliding non-matching executables. */
export async function resolveVerifiedCliCommandAsync(
  command: string,
  options: VerifiedCliCommandOptions
): Promise<string | null> {
  const { env, verify, signal, includeInstallDirectories = true } = options
  signal?.throwIfAborted()
  const mounts = options.mounts ?? (await readGuestWindowsDriveMountsAsync())
  signal?.throwIfAborted()
  const homePath = options.homePath ?? env.HOME ?? env.USERPROFILE ?? homedir()
  const rawPath = options.pathEnv === undefined ? (env.PATH ?? env.Path ?? null) : options.pathEnv
  const filteredPath =
    mounts.length > 0 && rawPath !== null ? withoutWindowsDriveMountDirs(rawPath, mounts) : rawPath
  const tried = new Set<string>()

  if (filteredPath) {
    const pathCandidates = await resolveCliCommandCandidatesAsync(command, {
      pathEnv: filteredPath,
      homePath,
      installDirAllowed: () => false,
      ...(signal ? { signal } : {})
    })
    const matched = await firstVerifiedCandidate(pathCandidates, tried, env, verify, signal)
    if (matched) {
      return matched
    }
  }

  if (!includeInstallDirectories) {
    return null
  }
  const installCandidates = await resolveCliCommandCandidatesAsync(command, {
    pathEnv: null,
    homePath,
    skipPathSearch: true,
    installDirAllowed:
      mounts.length > 0
        ? (dir) => !isUnderWindowsDriveMount(dir.replace(/\/+$/, ''), mounts)
        : () => true,
    ...(signal ? { signal } : {})
  })
  return firstVerifiedCandidate(installCandidates, tried, env, verify, signal)
}

/** Resolves a bare command only across relative/empty PATH entries under `cwd`, verifying matches. */
export async function resolveVerifiedRelativeCommandAsync(
  command: string,
  env: Readonly<Record<string, string | undefined>>,
  cwd: string,
  verify: AcpCommandCandidateVerifier,
  signal?: AbortSignal
): Promise<string | null> {
  if (/[\\/]/.test(command)) {
    return null
  }
  const rawPath = env.PATH ?? env.Path
  if (!rawPath) {
    return null
  }
  const pathApi = process.platform === 'win32' ? win32 : posix
  const relativeEntries = rawPath
    .split(delimiter)
    .filter((rawEntry) => {
      const entry = normalizePathEntry(process.platform, rawEntry.trim())
      if (process.platform === 'win32') {
        return Boolean(entry) && !pathApi.isAbsolute(entry)
      }
      return !pathApi.isAbsolute(entry)
    })
    .join(delimiter)
  if (
    relativeEntries.length === 0 &&
    (process.platform === 'win32' || !rawPath.split(':').includes(''))
  ) {
    return null
  }
  const resolvedPath = pathEnvRelativeTo(relativeEntries, cwd)
  if (!resolvedPath) {
    return null
  }
  const stringEnv = Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
  return resolveVerifiedCliCommandAsync(command, {
    pathEnv: resolvedPath,
    env: stringEnv,
    verify,
    includeInstallDirectories: false,
    ...(signal ? { signal } : {})
  })
}
