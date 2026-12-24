import type {
  AiVaultCopyCommandRequest,
  AiVaultPrepareSessionResumeArgs,
  AiVaultPrepareSessionResumeResult
} from '../../shared/ai-vault/resume/ai-vault-resume-preparation'
import type { AiVaultSearchResponse } from '../../shared/ai-vault/search/ai-vault-search-types'
import { buildAiVaultResumeCommand } from '../../shared/ai-vault/resume/ai-vault-resume-command'
import { resolveCommandOnLocalPath } from '../command-path/command-path-resolver'
import { probeOpenCodeLaunchCapabilities } from '../opencode/model-launch/opencode-launch-capabilities'
import { blockedWslDistroForPath, wslDistroForPath } from '../wsl/filesystem/wsl-unc-access-gate'

/** OpenCode 2 also installs as plain `opencode`; undefined when `opencode2` exists or `opencode` is not 2.x. */
export async function installedOpenCode2Command(
  wslDistro: string | null,
  cachedWslOnly = false
): Promise<string | undefined> {
  const pluginApi = async (command: string) =>
    (
      await probeOpenCodeLaunchCapabilities({
        command,
        env: process.env,
        ...(wslDistro ? { wsl: { distro: wslDistro, cachedOnly: cachedWslOnly } } : {})
      })
    )?.pluginApi
  const hasOpenCode2 = wslDistro
    ? (await pluginApi('opencode2')) !== 'unknown'
    : (await resolveCommandOnLocalPath('opencode2')) !== null
  return !hasOpenCode2 && (await pluginApi('opencode')) === 'v2'
    ? 'opencode --standalone'
    : undefined
}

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
  const installedAgentCommand = await installedOpenCode2Command(
    wslDistroForPath(args.filePath),
    copying
  )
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
