import { homedir } from 'node:os'
import { delimiter } from 'node:path'
import { SshHostNotServedError } from '../providers/ssh-host-not-served-error'
import { detectWslCommandsOnPath } from '../ipc/preflight/preflight-wsl-agent-detection'
import { detectCommandsInInstallDirs } from '../../shared/agent-launch/installation/local-agent-install-dir-detection'
import {
  getPreflightWslTarget,
  type PreflightRuntimeContext
} from '../ipc/preflight/preflight-runtime-target'
import { findCommandsOnLocalPath } from '../ipc/command-path/command-path-resolver'
import { buildLocalPreflightEnv } from '../ipc/preflight/preflight-local-env'
import { readGuestWindowsDriveMounts } from '../wsl/filesystem/wsl-guest-windows-drive-path'
import { hasPathSeparatorToken } from '../../shared/agent-launch/installation/managed-agent-command-token'
import { resolveVerifiedCliCommandAsync } from '../acp/launch/acp-verified-command'
import { dshInstallDirectories, isDeepSeekHarnessDshBinary } from '../dsh/dsh-binary-identity'

export async function detectAgentCommandsOnHost(
  commands: readonly string[],
  options: { connectionId?: string | null; context?: PreflightRuntimeContext } = {}
): Promise<Set<string>> {
  if (options.connectionId) {
    throw new SshHostNotServedError(options.connectionId)
  }
  const context = options.context
  const wslTarget = getPreflightWslTarget(context)
  if (wslTarget) {
    return detectWslCommandsOnPath(wslTarget, commands)
  }
  // Bounded directory scans avoid repeated probes for missing commands (#34636).
  const onPathCommands = await findCommandsOnLocalPath(commands, {
    env: buildLocalPreflightEnv()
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
    guestMounts.length > 0 ? buildLocalPreflightEnv(guestMounts)?.PATH : undefined,
    { skipPathSearch: true }
  )
  const foundCommands = new Set(
    commands.filter((cmd) => onPathCommands.has(cmd) || installDirCommands.has(cmd))
  )
  if (foundCommands.has('dsh')) {
    const rawEnv = buildLocalPreflightEnv(guestMounts) ?? process.env
    const env = Object.fromEntries(
      Object.entries(rawEnv).filter((entry): entry is [string, string] => entry[1] !== undefined)
    )
    const homePath = env.HOME ?? env.USERPROFILE ?? homedir()
    const pathEnv = [env.PATH ?? env.Path, ...dshInstallDirectories({ env, homePath })]
      .filter((entry): entry is string => Boolean(entry))
      .join(delimiter)
    const verifiedDsh = await resolveVerifiedCliCommandAsync('dsh', {
      pathEnv,
      homePath,
      env,
      mounts: guestMounts,
      verify: ({ candidatePath, env: candidateEnv, signal }) =>
        isDeepSeekHarnessDshBinary(candidatePath, { env: candidateEnv, signal })
    })
    if (!verifiedDsh) {
      foundCommands.delete('dsh')
    }
  }
  return foundCommands
}
