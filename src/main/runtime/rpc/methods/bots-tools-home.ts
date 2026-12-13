// A bot's tools folder on this host, with the agent CLI and account its next chat runs.
import { join } from 'node:path'
import { requireLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { Bot, BotAgent } from '../../../../shared/bot-types'
import { botHomeFolder } from '../../../bots/bot-home'
import { botToolRelay } from '../../../bots/tool-relay/bot-tool-relay'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import type { BotToolsFolder, BotToolsHome } from '../../../bots/bot-tools-host'
import { claudeConfigDirEnvPatch } from '../../../claude/structured/launch/claude-config-dir-pin'
import { structuredAgentHostLaunchSources } from '../../agent-session/launch/structured-agent-launch-support'
import { structuredAgentRuntimeMetadata } from '../../agent-session/installation/structured-agent-runtime-metadata'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { InvalidArgumentError } from '../core'

export const botToolSignInFolder = (botId: string): string =>
  join(getProfileUserDataPath(), 'bot-tool-sign-in', botId)

/** The bot's tools on this host, with the agent CLI and account its next turn runs for Claude Code and Codex. */
export async function botToolsHome(runtime: OrcaRuntimeService, bot: Bot): Promise<BotToolsHome> {
  const bots = runtime.bots.list()
  const current = bots.find((entry) => entry.id === bot.id)
  const agent = bot.agent
  return toolsHomeFor(runtime, agent, {
    botId: bot.id,
    folder: botHomeFolder(bot),
    signInFolder: botToolSignInFolder(bot.id),
    // Sample live opt-in alongside hostRevocationGeneration so a stale Bot snapshot can't restore a revoked grant.
    hostMcpServers: current?.hostMcpServers === true,
    hostRevocationGeneration: botToolRelay.hostRevocationGeneration(bot.id),
    otherBotFolders: bots
      .filter((other) => other.id !== bot.id && other.agent === agent)
      .map((other) => botHomeFolder(other))
  })
}

/** A tools folder with the agent CLI and account a new chat runs for Claude Code and Codex. */
export async function toolsHomeFor(
  runtime: OrcaRuntimeService,
  agent: BotAgent,
  folder: BotToolsFolder
): Promise<BotToolsHome> {
  if (agent !== 'claude' && agent !== 'codex') {
    return { ...folder, agent }
  }
  const release = new AbortController()
  try {
    const sources = await structuredAgentHostLaunchSources(agent, runtime, release.signal)
    const program = structuredAgentRuntimeMetadata(agent)?.chatProgram
    if (!program) {
      throw new InvalidArgumentError(`${agent} isn't available on this computer.`)
    }
    const { command, prefixArgs, env } = await program.resolve(sources.env, sources.commandSettings)
    const home = requireLegacyAgentSessionAccountHome(sources.accountHome).path
    // As a chat's launch pins it: only a non-default home; the CLI then reads the config dir its env names.
    const cliEnv = agent === 'claude' ? { ...env, ...claudeConfigDirEnvPatch(home, { env }) } : env
    return {
      ...folder,
      agent,
      command,
      prefixArgs: [...prefixArgs],
      env: cliEnv,
      accountHome: agent === 'claude' ? cliEnv.CLAUDE_CONFIG_DIR?.trim() || null : home
    }
  } finally {
    release.abort()
  }
}
