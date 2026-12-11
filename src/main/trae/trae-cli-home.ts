import { homedir } from 'node:os'
import { basename, dirname, join, posix } from 'node:path'
import { parseWslUncPath, toWindowsWslUncPath } from '../../shared/file-access/wsl-paths'
import { resolveAbsoluteDirOverride } from '../../shared/file-access/absolute-dir-override'

export type TraeCliHomes = {
  /** Windows/host spelling used to read the transcript and title index. */
  hostHome: string
  /** Path recorded for resumes; a Linux path for WSL sessions. */
  accountHomePath: string
  /** Transcript store containing the session, used to resolve inherited history. */
  hostSessionsRoot: string
}

export function resolveTraeCliHome(
  env: NodeJS.ProcessEnv = process.env,
  homePath = homedir()
): string {
  const shared = resolveAbsoluteDirOverride(env.TRAE_HOME, join(homePath, '.trae'))
  return resolveAbsoluteDirOverride(env.TRAECLI_HOME, join(shared, 'cli'))
}

function enclosingSessionsDir(filePath: string): string | null {
  const matches = (name: string): boolean =>
    process.platform === 'win32' ? name.toLowerCase() === 'sessions' : name === 'sessions'
  let current = dirname(filePath)
  for (;;) {
    if (matches(basename(current))) {
      return current
    }
    const parent = dirname(current)
    if (parent === current) {
      return null
    }
    current = parent
  }
}

function enclosingPosixSessionsDir(linuxPath: string): string | null {
  let current = posix.dirname(linuxPath)
  for (;;) {
    if (posix.basename(current) === 'sessions') {
      return current
    }
    const parent = posix.dirname(current)
    if (parent === current) {
      return null
    }
    current = parent
  }
}

/** CLI homes for a discovered session file: host-readable for reads, guest Linux for resumes. */
export function traeCliHomesForSessionFile(filePath: string): TraeCliHomes {
  const wsl = parseWslUncPath(filePath)
  if (wsl) {
    const sessionsDir = enclosingPosixSessionsDir(wsl.linuxPath)
    if (sessionsDir) {
      const accountHomePath = posix.dirname(sessionsDir)
      return {
        hostHome: toWindowsWslUncPath(accountHomePath, wsl.distro),
        accountHomePath,
        hostSessionsRoot: toWindowsWslUncPath(sessionsDir, wsl.distro)
      }
    }
  }
  const sessionsDir = enclosingSessionsDir(filePath)
  if (sessionsDir) {
    const accountHomePath = dirname(sessionsDir)
    return { hostHome: accountHomePath, accountHomePath, hostSessionsRoot: sessionsDir }
  }
  const home = resolveTraeCliHome()
  return { hostHome: home, accountHomePath: home, hostSessionsRoot: dirname(filePath) }
}
