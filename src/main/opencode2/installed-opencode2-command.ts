import { win32 } from 'node:path'
import {
  InFlightPromiseDedupe,
  stableInFlightKey
} from '../../shared/concurrency/in-flight-promise-dedupe'
import {
  AI_VAULT_COPY_COMMAND_TIMEOUT_MS,
  type AiVaultCopyCommandRequest,
  type AiVaultPrepareSessionResumeArgs,
  type AiVaultPrepareSessionResumeResult
} from '../../shared/ai-vault/resume/ai-vault-resume-preparation'
import type { AiVaultSearchResponse } from '../../shared/ai-vault/search/ai-vault-search-types'
import { buildAiVaultResumeCommand } from '../../shared/ai-vault/resume/ai-vault-resume-command'
import { stripWindowsPathQuotes } from '../../shared/shell/command-resolution/node-cli-command-resolution'
import { quotePosixShellUnlessPlain } from '../../shared/shell/launch/shell-argument-quoting'
import {
  copyWindowsDiscoveryPaths,
  readWindowsDiscoveryPath
} from '../pty/environment/windows-discovery-path'
import { resolveCommandOnLocalPath } from '../command-path/command-path-resolver'
import { probeOpenCodeLaunchCapabilities } from '../opencode/model-launch/opencode-launch-capabilities'
import {
  readGuestWindowsDriveMountsAsync,
  withoutWindowsDriveMountDirs
} from '../wsl/filesystem/wsl-guest-windows-drive-path'
import { windowsSearchPathMayReachWsl } from '../wsl/filesystem/wsl-mapped-drive-verification'
import { blockedWslDistroForPath, wslDistroForPath } from '../wsl/filesystem/wsl-unc-access-gate'

/** OpenCode 2 also installs as plain `opencode`; undefined when `opencode2` exists or `opencode` is not 2.x. */
export async function installedOpenCode2Command(
  wslDistro: string | null,
  copying = false
): Promise<string | undefined> {
  // On a WSL host, a Windows copy must not become the command: it can't open the distro's sessions.
  const mounts = wslDistro ? [] : await readGuestWindowsDriveMountsAsync()
  let env =
    mounts.length > 0
      ? { ...process.env, PATH: withoutWindowsDriveMountDirs(process.env.PATH ?? '', mounts) }
      : process.env
  if (copying && !wslDistro && process.platform === 'win32') {
    // Check and search the same PATH even if the environment changes while resolving a drive.
    env = { ...process.env }
    copyWindowsDiscoveryPaths(process.env, env)
    const dirs = readWindowsDiscoveryPath(env)?.split(';') ?? []
    const paths = dirs.map((dir) => {
      const path = win32
        .join(stripWindowsPathQuotes(dir), 'opencode')
        .replace(/^[\\/]{2}[?.][\\/](?=[a-z]:)/i, '')
      return /^[\\/](?![\\/])/.test(path) ? win32.resolve(path) : path
    })
    if (await windowsSearchPathMayReachWsl(paths)) {
      return undefined
    }
  }
  const pluginApi = async (command: string) =>
    (
      await probeOpenCodeLaunchCapabilities({
        command,
        env,
        ...(wslDistro ? { wsl: { distro: wslDistro, cachedOnly: copying } } : {})
      })
    )?.pluginApi
  const hasOpenCode2 = wslDistro
    ? (await pluginApi('opencode2')) !== 'unknown'
    : (await resolveCommandOnLocalPath('opencode2', { env })) !== null
  if (hasOpenCode2 || (await pluginApi('opencode')) !== 'v2') {
    return undefined
  }
  // The terminal's own PATH can put a Windows copy first, so name the distro's.
  const distroCopy = mounts.length > 0 ? await resolveCommandOnLocalPath('opencode', { env }) : null
  return `${distroCopy ? quotePosixShellUnlessPlain(distroCopy) : 'opencode'} --standalone`
}

const windowsCopies = new InFlightPromiseDedupe<string | undefined>(
  AI_VAULT_COPY_COMMAND_TIMEOUT_MS,
  1
)

export async function withInstalledOpenCode2Command(
  args: Pick<AiVaultPrepareSessionResumeArgs, 'agent' | 'filePath'> | AiVaultCopyCommandRequest,
  result: AiVaultPrepareSessionResumeResult
): Promise<AiVaultPrepareSessionResumeResult> {
  if (args.agent !== 'opencode2') {
    return result
  }
  const copying = 'copyCommandOnly' in args
  if (copying) {
    // A cold or inconclusive version cache needs no running-distro check.
    const distro = wslDistroForPath(args.filePath)
    if (distro && !(await installedOpenCode2Command(distro, true))) {
      return result
    }
    if (await blockedWslDistroForPath(args.filePath, undefined, { leaseMs: 0, fresh: true })) {
      return result
    }
  }
  // Read the current host and cache again after the gate without starting a guest.
  const distro = wslDistroForPath(args.filePath)
  const lookup = () => installedOpenCode2Command(distro, copying)
  const installedAgentCommand = await (copying && !distro && process.platform === 'win32'
    ? windowsCopies.run(
        stableInFlightKey([
          readWindowsDiscoveryPath(process.env),
          process.env.PATHEXT,
          process.env.SystemDrive
        ]),
        lookup
      )
    : lookup())
  return installedAgentCommand ? { ...result, installedAgentCommand } : result
}

/** The index stores each resume command without checking which binary the host has. */
export async function withInstalledOpenCode2SearchCommands(
  response: AiVaultSearchResponse
): Promise<AiVaultSearchResponse> {
  if (response.kind !== 'results') {
    return response
  }
  const commands = new Map<string | null, Promise<string | undefined>>()
  const hits = await Promise.all(
    response.hits.map(async (hit) => {
      const { agent, cwd, resumeCommand, sessionId, source } = hit
      if (
        agent !== 'opencode2' ||
        resumeCommand === undefined ||
        !source.filePath ||
        // A search must not start a stopped distro.
        (await blockedWslDistroForPath(source.filePath))
      ) {
        return hit
      }
      const distro = wslDistroForPath(source.filePath)
      const command = commands.get(distro) ?? installedOpenCode2Command(distro)
      commands.set(distro, command)
      const commandOverride = await command
      return commandOverride
        ? {
            ...hit,
            resumeCommand: buildAiVaultResumeCommand({
              agent,
              sessionId,
              cwd,
              platform: distro ? 'linux' : process.platform,
              commandOverride
            })
          }
        : hit
    })
  )
  return { ...response, hits }
}
