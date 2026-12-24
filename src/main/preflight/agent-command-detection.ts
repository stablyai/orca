import { hasCachedPersistedWindowsPath } from '../pty/environment/windows-environment-path'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'
import { detectWslCommandsOnPath } from '../ipc/preflight/preflight-wsl-agent-detection'
import { detectCommandsInInstallDirs } from '../../shared/agent-launch/installation/local-agent-install-dir-detection'
import {
  getPreflightWslTarget,
  type PreflightRuntimeContext
} from '../ipc/preflight/preflight-runtime-target'
import type { PathFolderGuard } from '../ipc/command-path/command-path-reads'
import { findCommandsOnLocalPath } from '../ipc/command-path/command-path-resolver'
import { buildLocalPreflightEnv } from '../ipc/preflight/preflight-local-env'
import {
  readWindowsDiscoveryPath,
  withWindowsDiscoveryPath
} from '../pty/environment/windows-app-path'
import { readGuestWindowsDriveMounts } from '../wsl/filesystem/wsl-guest-windows-drive-path'
import { hasPathSeparatorToken } from '../../shared/agent-launch/installation/managed-agent-command-token'

/** Whether each command was on this computer, by the newest agent scan that could tell. */
const lastAnswers = new Map<string, { scan: number; found: boolean; searchedPath?: string }>()
let startedScans = 0

/** A folder that stopped answering says nothing about its commands, so they stay as last found. */
function keepUnansweredCommands({
  commands,
  found,
  undecided,
  scan,
  searchedPath,
  sawSilence
}: {
  commands: readonly string[]
  found: Set<string>
  undecided?: Set<string>
  scan: number
  searchedPath?: string
  sawSilence: boolean
}): void {
  for (const command of commands) {
    const last = lastAnswers.get(command)
    if (!found.has(command) && sawSilence) {
      if (last?.found) {
        found.add(command)
      } else if (!last || last.searchedPath !== searchedPath) {
        undecided?.add(command)
      }
    } else if (!last || last.scan < scan) {
      // A scan held up by a silent folder can end after a newer one, with older answers.
      lastAnswers.set(command, { scan, found: found.has(command), searchedPath })
    }
  }
}

export async function detectAgentCommandsOnHost(
  commands: readonly string[],
  options: {
    connectionId?: string | null
    context?: PreflightRuntimeContext
    useCachedPathOnly?: boolean
    /** For agent lists; a launch waits for a slow folder instead. */
    silentFolders?: PathFolderGuard
    /** Receives the commands that may be in a folder that never answered. */
    undecided?: Set<string>
  } = {}
): Promise<Set<string>> {
  if (options.connectionId) {
    throw new SshHostNotServedError(options.connectionId)
  }
  const scan = ++startedScans
  const context = options.context
  const wslTarget = getPreflightWslTarget(context)
  if (wslTarget) {
    return detectWslCommandsOnPath(wslTarget, commands)
  }
  // Passive scans reuse even expired snapshots, but a registry change invalidates the snapshot.
  const envOptions =
    options.useCachedPathOnly && hasCachedPersistedWindowsPath()
      ? { useCachedWindowsPathOnly: true }
      : undefined
  const env = withWindowsDiscoveryPath(await buildLocalPreflightEnv(undefined, envOptions))
  const searchedPath = readWindowsDiscoveryPath(env ?? process.env)
  // Bounded directory scans avoid repeated probes for missing commands (#34636).
  const onPathCommands = await findCommandsOnLocalPath(commands, {
    env,
    silentFolders: options.silentFolders
  })
  // A path was already checked directly; the install-dir fallback would count any absolute path as found.
  const missedCommands = commands.filter(
    (cmd) => !onPathCommands.has(cmd) && !hasPathSeparatorToken(cmd)
  )
  // Resolve cold-GUI install dirs once; use the same WSL-filtered PATH while retaining process PATH elsewhere.
  const guestMounts = readGuestWindowsDriveMounts()
  // The batch includes the fallback's PATH normalization and Windows executable names.
  const installDirCommands = await detectCommandsInInstallDirs(
    missedCommands,
    guestMounts.length > 0
      ? (await buildLocalPreflightEnv(guestMounts, envOptions))?.PATH
      : undefined,
    {
      skipPathSearch: true,
      useCachedCodexAppDirs: options.useCachedPathOnly,
      silentFolders: options.silentFolders
    }
  )
  const foundCommands = new Set(
    commands.filter((cmd) => onPathCommands.has(cmd) || installDirCommands.has(cmd))
  )
  const sawSilence = options.silentFolders?.sawSilence === true
  keepUnansweredCommands({
    commands,
    found: foundCommands,
    undecided: options.undecided,
    scan,
    searchedPath,
    sawSilence
  })
  return foundCommands
}
