import { constants } from 'node:fs'
import { access, lstat, realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import type { CodexAppServerLaunch } from '../../app-server/codex-app-server-connection'
import type { CodexSharedServerFreshStartCheck } from '../../app-server/shared-servers/codex-shared-server-pool'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { resolveProviderChildEnv } from '../../../provider-process/provider-process-launch'
import { processEnvWithoutAgentSession } from '../../../../shared/agent-launch/startup/parent-agent-session-env'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

type Candidate = {
  home: string
  parent: string
  workspace: string
  userHome: string
  platform: NodeJS.Platform
}
type RealDirectory = { path: string; dev: number; ino: number }

/** A new shared server would start in System Default's ~/.codex, which was missing at this open
 *  while the chat's own folder was there; `current` re-proves attempt and selection at commit. */
export function codexSystemHomeMissingCheck(input: {
  platform: NodeJS.Platform
  codexVersion: string | null | undefined
  current: () => boolean
}): CodexSharedServerFreshStartCheck {
  return async (chatLaunch, serverLaunch) => {
    const candidate = systemHomeCandidate(input, chatLaunch, serverLaunch)
    if (!candidate || !(await observedMissing(candidate).catch(() => false))) {
      return null
    }
    return () =>
      input.current() && samePath(getSystemCodexHomePath(), candidate.home, input.platform)
        ? new AgentSessionPreSpawnError(
            new Error('Codex System Default home was missing when a shared app-server would start'),
            { reason: 'codexSystemHomeMissing' }
          )
        : null
  }
}

function systemHomeCandidate(
  input: { platform: NodeJS.Platform; codexVersion: string | null | undefined },
  chatLaunch: CodexAppServerLaunch,
  serverLaunch: CodexAppServerLaunch
): Candidate | null {
  const { platform } = input
  if (
    (platform !== 'darwin' && platform !== 'linux' && platform !== 'win32') ||
    !input.codexVersion ||
    !cleanAbsolute(serverLaunch.command, platform) ||
    serverLaunch.command !== chatLaunch.command
  ) {
    return null
  }
  const pathOps = platform === 'win32' ? win32 : posix
  const home = chatLaunch.env?.CODEX_HOME
  const workspace = chatLaunch.cwd
  if (
    !cleanAbsolute(home, platform) ||
    !cleanAbsolute(workspace, platform) ||
    samePath(home, workspace, platform) ||
    pathOps.basename(home) !== '.codex' ||
    !samePath(home, getSystemCodexHomePath(), platform) ||
    // Folder-sensitive launches keep the chat's cwd in the shared server spec.
    serverLaunch.cwd !== home
  ) {
    return null
  }
  // The child's own environment, as both the app-owned and the relayed spawn resolve it.
  const childEnv = resolveProviderChildEnv(serverLaunch, processEnvWithoutAgentSession(platform))
  const childCodexHome = readEnv(childEnv, 'CODEX_HOME', platform)
  const userHome =
    platform === 'win32' ? (readEnv(childEnv, 'USERPROFILE', platform) ?? homedir()) : childEnv.HOME
  if (
    !childCodexHome ||
    !samePath(childCodexHome, home, platform) ||
    !cleanAbsolute(userHome, platform)
  ) {
    return null
  }
  return { home, parent: pathOps.dirname(home), workspace, userHome, platform }
}

function readEnv(
  env: NodeJS.ProcessEnv,
  key: string,
  platform: NodeJS.Platform
): string | undefined {
  if (platform !== 'win32') {
    return env[key]
  }
  const upper = key.toUpperCase()
  const match = Object.keys(env).find((name) => name.toUpperCase() === upper)
  return match ? env[match] : undefined
}

function samePath(a: string, b: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** Absolute with no `.`/`..` or repeated separators left to resolve. */
function cleanAbsolute(path: string | undefined, platform: NodeJS.Platform): path is string {
  if (path === undefined) {
    return false
  }
  if (platform === 'win32') {
    return (
      (/^[A-Za-z]:\\/.test(path) || path.startsWith('\\\\')) &&
      win32.normalize(path) === path &&
      (win32.parse(path).root === path || !path.endsWith('\\'))
    )
  }
  return (
    path.startsWith('/') && posix.normalize(path) === path && (path === '/' || !path.endsWith('/'))
  )
}

/** Read-only, and seen again after the folder check, so a home created meanwhile declines. */
async function observedMissing(candidate: Candidate): Promise<boolean> {
  if (!(await absent(candidate.home))) {
    return false
  }
  const parent = await homeParent(candidate)
  if (!parent || !(await searchable(candidate.workspace, candidate.platform))) {
    return false
  }
  const again = await homeParent(candidate)
  return (
    again !== null &&
    samePath(again.path, parent.path, candidate.platform) &&
    again.dev === parent.dev &&
    again.ino === parent.ino &&
    (await absent(candidate.home)) &&
    (await searchable(candidate.workspace, candidate.platform))
  )
}

/** The real folder ~/.codex would be made in: HOME's, searchable and writable by this user. */
async function homeParent(candidate: Candidate): Promise<RealDirectory | null> {
  const path = await realpath(candidate.parent)
  if (!samePath(await realpath(candidate.userHome), path, candidate.platform)) {
    return null
  }
  const stats = await stat(path)
  if (!stats.isDirectory()) {
    return null
  }
  const traverse = candidate.platform === 'win32' ? constants.R_OK : constants.X_OK
  await access(path, constants.W_OK | traverse)
  return { path, dev: stats.dev, ino: stats.ino }
}

/** Only ENOENT is absence: a file, a dangling link or an unreadable entry is something there. */
async function absent(path: string): Promise<boolean> {
  try {
    await lstat(path)
    return false
  } catch (error) {
    if (errnoCodeOrUnknown(error) === 'ENOENT') {
      return true
    }
    throw error
  }
}

async function searchable(path: string, platform: NodeJS.Platform): Promise<boolean> {
  if (!(await stat(path)).isDirectory()) {
    return false
  }
  await access(path, platform === 'win32' ? constants.R_OK : constants.X_OK)
  return true
}
