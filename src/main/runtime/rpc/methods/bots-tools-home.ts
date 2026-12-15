import { requireLegacyAgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { BotAgent } from '../../../../shared/bot-types'
import type { BotToolsFolder, BotToolsHome } from '../../../bots/bot-tools-host'
import { claudeConfigDirEnvPatch } from '../../../claude/structured/launch/claude-config-dir-pin'
import { structuredAgentHostLaunchSources } from '../../agent-session/launch/structured-agent-launch-support'
import { structuredAgentRuntimeMetadata } from '../../agent-session/installation/structured-agent-runtime-metadata'
import { acpLaunchSpecFor } from '../../../acp/launch/acp-launch-registry'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { InvalidArgumentError } from '../core'

/** A tools folder with the agent CLI and account a new chat runs for Claude Code, Codex and OpenCode. */
export async function toolsHomeFor(
  runtime: OrcaRuntimeService,
  agent: BotAgent,
  folder: BotToolsFolder
): Promise<BotToolsHome> {
  if (agent !== 'claude' && agent !== 'codex' && agent !== 'opencode' && agent !== 'opencode2') {
    return { ...folder, agent }
  }
  const release = new AbortController()
  try {
    if (agent === 'opencode' || agent === 'opencode2') {
      return {
        ...folder,
        agent,
        env: await openCodeToolsEnvironment(runtime, agent, release.signal)
      }
    }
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

/** Resolve the same account-aware environment an OpenCode chat uses, without resolving its CLI. */
async function openCodeToolsEnvironment(
  runtime: OrcaRuntimeService,
  agent: 'opencode' | 'opencode2',
  signal: AbortSignal
): Promise<Record<string, string>> {
  const spec = acpLaunchSpecFor(agent)
  if (!spec) {
    throw new InvalidArgumentError(`${agent} isn't available on this computer.`)
  }
  const sources = await structuredAgentHostLaunchSources(agent, runtime, signal)
  return spec.account.environment(sources.accountHome, sources.env)
}
