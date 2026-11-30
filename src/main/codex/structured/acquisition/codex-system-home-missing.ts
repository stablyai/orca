import { constants } from 'node:fs'
import { access, lstat, realpath, stat } from 'node:fs/promises'
import { basename, dirname, posix } from 'node:path'
import type { CodexAppServerLaunch } from '../../app-server/codex-app-server-connection'
import { codexLaunchArgsFolderSensitive } from '../../app-server/shared-servers/codex-shared-server-key'
import type { CodexSharedServerFreshStartCheck } from '../../app-server/shared-servers/codex-shared-server-pool'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { resolveProviderChildEnv } from '../../../provider-process/provider-process-launch'
import { processEnvWithoutAgentSession } from '../../../../shared/agent-launch/startup/parent-agent-session-env'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'

type Candidate = { home: string; parent: string; workspace: string; userHome: string }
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
      input.current() && getSystemCodexHomePath() === candidate.home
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
  if (
    (input.platform !== 'darwin' && input.platform !== 'linux') ||
    !input.codexVersion ||
    !cleanAbsolute(serverLaunch.command) ||
    serverLaunch.command !== chatLaunch.command ||
    codexLaunchArgsFolderSensitive(serverLaunch.args)
  ) {
    return null
  }
  const home = chatLaunch.env?.CODEX_HOME
  const workspace = chatLaunch.cwd
  if (
    !cleanAbsolute(home) ||
    !cleanAbsolute(workspace) ||
    home === workspace ||
    basename(home) !== '.codex' ||
    home !== getSystemCodexHomePath() ||
    serverLaunch.cwd !== home
  ) {
    return null
  }
  // The child's own environment, as both the app-owned and the relayed spawn resolve it.
  const childEnv = resolveProviderChildEnv(
    serverLaunch,
    processEnvWithoutAgentSession(input.platform)
  )
  const userHome = childEnv.HOME
  if (childEnv.CODEX_HOME !== home || !cleanAbsolute(userHome)) {
    return null
  }
  return { home, parent: dirname(home), workspace, userHome }
}

/** Absolute with no `.`/`..` or repeated separators left to resolve. */
function cleanAbsolute(path: string | undefined): path is string {
  return (
    path !== undefined &&
    path.startsWith('/') &&
    posix.normalize(path) === path &&
    (path === '/' || !path.endsWith('/'))
  )
}

/** Read-only, and seen again after the folder check, so a home created meanwhile declines. */
async function observedMissing(candidate: Candidate): Promise<boolean> {
  if (!(await absent(candidate.home))) {
    return false
  }
  const parent = await homeParent(candidate)
  if (!parent || !(await searchable(candidate.workspace))) {
    return false
  }
  const again = await homeParent(candidate)
  return (
    again !== null &&
    again.path === parent.path &&
    again.dev === parent.dev &&
    again.ino === parent.ino &&
    (await absent(candidate.home)) &&
    (await searchable(candidate.workspace))
  )
}

/** The real folder ~/.codex would be made in: HOME's, searchable and writable by this user. */
async function homeParent(candidate: Candidate): Promise<RealDirectory | null> {
  const path = await realpath(candidate.parent)
  if ((await realpath(candidate.userHome)) !== path) {
    return null
  }
  const stats = await stat(path)
  if (!stats.isDirectory()) {
    return null
  }
  await access(path, constants.W_OK | constants.X_OK)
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

async function searchable(path: string): Promise<boolean> {
  if (!(await stat(path)).isDirectory()) {
    return false
  }
  await access(path, constants.X_OK)
  return true
}
