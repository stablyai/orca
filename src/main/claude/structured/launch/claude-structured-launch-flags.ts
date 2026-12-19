import type { Options as ClaudeAgentSdkOptions } from '@anthropic-ai/claude-agent-sdk'
import type {
  ClaudeStreamJsonConnection,
  ClaudeStreamJsonLaunch
} from '../../claude-stream-json-connection'
import type {
  NativeChatVisualsLaunch,
  PrepareNativeChatVisuals
} from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import {
  CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
  CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS,
  CLAUDE_MCP_CONFIG_FLAG,
  CLAUDE_MCP_SERVERS_INITIALIZE_DELIVERY,
  CLAUDE_PLUGIN_DIR_FLAG,
  CLAUDE_PLUGIN_DIRS_ENV,
  CLAUDE_PROMPT_SUGGESTIONS_PAUSE_CONTROL,
  CLAUDE_THINKING_DISPLAY_FLAG,
  type ClaudeCliFlag,
  type ClaudeCliFlagCheck,
  type ClaudeCliFlagFact,
  type ClaudeCliFlagSupport,
  type ClaudeCliLaunch
} from '../../cli-capabilities/claude-cli-flag-support'
import { forgetSessionHostMcpDelivered } from '../../../mcp-servers/session-host-mcp-delivery'
import type { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'

const THINKING_DISPLAY_ARGS: Readonly<Record<string, string>> = { 'thinking-display': 'summarized' }

export type ClaudeLaunchFlags = {
  /** Show thinking text without enabling thinking for users who disabled it. */
  thinkingDisplayArgs: Readonly<Record<string, string>>
  visuals: { visuals: NativeChatVisualsLaunch; pluginDir: string | null } | null
  /** The host's setting allows suggestions and the CLI takes the pause control; a launch with no reader still drops it. */
  promptSuggestions: boolean
  /** Managed settings refused these at an earlier start, so this one leaves them out. */
  refused: { envToDelete: string[]; mcpConfig: boolean }
  mcpServersDelivery: ClaudeMcpServersDelivery
}

type ClaudeMcpServersDelivery = NonNullable<ClaudeAgentSdkOptions['mcpServersDelivery']>

/** Over stdin only where this CLI is known to read them there: on argv their env and headers are
 *  readable by every local user. Reuses a version already learned rather than wait on a probe. */
export async function claudeMcpServersDelivery(
  check: ClaudeCliFlagCheck
): Promise<ClaudeMcpServersDelivery> {
  const fact = await check(
    CLAUDE_MCP_SERVERS_INITIALIZE_DELIVERY,
    CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
    false
  )
  return fact === 'supported' ? 'initialize' : 'argv'
}

/**
 * A launch's servers and how they reach Claude. A bot's relay key never goes to env for a version
 * that isn't known: its CLI's version is waited for, and while still unknown the servers that carry
 * the key are left out of this start. Only a CLI known to need argv names the key in env.
 */
export async function claudeLaunchServersFor(
  tools: SessionMcpTools,
  delivery: ClaudeMcpServersDelivery,
  check: ClaudeCliFlagCheck
): Promise<{ tools: SessionMcpTools; mcpServersDelivery: ClaudeMcpServersDelivery }> {
  if (delivery === 'initialize' || !tools.carriesRelayKey) {
    return { tools, mcpServersDelivery: delivery }
  }
  const fact = await check(
    CLAUDE_MCP_SERVERS_INITIALIZE_DELIVERY,
    CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS,
    true
  )
  if (fact === 'supported') {
    return { tools, mcpServersDelivery: 'initialize' }
  }
  if (fact === 'unsupported') {
    return { tools: tools.namingRelayKeyInEnv(), mcpServersDelivery: 'argv' }
  }
  console.warn(
    "[claude] Claude Code's version is unknown, so this bot chat starts without its tools that go through Orca's relay."
  )
  return { tools: tools.withoutRelayKey(), mcpServersDelivery: delivery }
}

/** A chat's `claudeLaunchServersFor`, and its flags with how they're sent. */
export async function claudeSentServers(
  sessionId: string,
  tools: SessionMcpTools,
  flags: ClaudeLaunchFlags,
  check: ClaudeCliFlagCheck
): Promise<{ delivered: SessionMcpTools; sent: ClaudeLaunchFlags }> {
  // Managed settings refuse the servers, so the launch passes none.
  if (flags.refused.mcpConfig) {
    return { delivered: tools, sent: flags }
  }
  const { tools: delivered, mcpServersDelivery } = await claudeLaunchServersFor(
    tools,
    flags.mcpServersDelivery,
    check
  )
  // A host server left out for an unknown CLI isn't the session's.
  forgetSessionHostMcpDelivered(
    sessionId,
    [...tools.hostNames].filter((name) => !delivered.hostNames.has(name))
  )
  return { delivered, sent: { ...flags, mcpServersDelivery } }
}

/** The CLI a stream-json launch starts, as flag checks key it. */
export function claudeCliLaunchOf(launch: ClaudeStreamJsonLaunch): ClaudeCliLaunch {
  return {
    command: launch.pathToClaudeCodeExecutable,
    prefixArgs: launch.prefixArgs,
    cwd: launch.cwd,
    env: launch.env ?? {}
  }
}

/** The SDK ends a session whose CLI could not read the servers sent in initialize; its exit error
 *  does not carry why, so the next start learns it here and sends them on argv. */
export function learnClaudeMcpServersDeliveryRefusal(
  support: Pick<ClaudeCliFlagSupport, 'observeExit'>,
  launch: ClaudeStreamJsonLaunch,
  connection: Pick<ClaudeStreamJsonConnection, 'initializationResult'>
): void {
  if (launch.options.mcpServersDelivery !== 'initialize') {
    return
  }
  connection.initializationResult().catch((error: unknown) => {
    if (error instanceof Error) {
      support.observeExit(claudeCliLaunchOf(launch), error)
    }
  })
}

/** Whether this CLI loads plugin folders, which the visuals skill needs; a launch and a resting
 *  `/` probe ask the same check. */
export async function claudeTakesPluginDirs(
  cliFlags: Pick<ClaudeCliFlagSupport, 'check'> | undefined,
  launch: ClaudeCliLaunch
): Promise<boolean> {
  return (
    (await cliFlags?.check(CLAUDE_PLUGIN_DIR_FLAG, launch, CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS)) ===
    'supported'
  )
}

export async function resolveClaudeLaunchFlags(
  deps: {
    cliFlags?: Pick<ClaudeCliFlagSupport, 'check'>
    prepareVisuals?: PrepareNativeChatVisuals
    promptSuggestions?: () => boolean
  },
  sessionId: string,
  launch: ClaudeCliLaunch
): Promise<ClaudeLaunchFlags> {
  const check = async (
    flag: ClaudeCliFlag,
    ...budget: [budgetMs?: number, startProbe?: boolean]
  ): Promise<ClaudeCliFlagFact> =>
    deps.cliFlags ? deps.cliFlags.check(flag, launch, ...budget) : 'unknown'
  const thinking = async (...budget: [budgetMs?: number, startProbe?: boolean]) =>
    (await check(CLAUDE_THINKING_DISPLAY_FLAG, ...budget)) === 'supported'
  // A missed plugin probe disables the skill for the session, so allow the full probe timeout.
  const preparedVisuals = deps.prepareVisuals?.(sessionId) ?? Promise.resolve(null)
  const [thinksFirst, visuals, loadsPlugins] = await Promise.all([
    thinking(),
    preparedVisuals,
    preparedVisuals.then(async (visuals) =>
      visuals ? await claudeTakesPluginDirs(deps.cliFlags, launch) : false
    )
  ])
  // Reuse any version learned by the plugin check without starting a new probe.
  const thinks =
    thinksFirst || (visuals ? await thinking(CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS, false) : false)
  // Unproven support stays off: each suggestion is a model request.
  const suggests =
    deps.promptSuggestions?.() === true &&
    (await check(
      CLAUDE_PROMPT_SUGGESTIONS_PAUSE_CONTROL,
      CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
      false
    )) === 'supported'
  const refused = async (flag: ClaudeCliFlag) =>
    (await check(flag, CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS, false)) === 'unsupported'
  const [pluginDirsEnvRefused, mcpConfigRefused, mcpServersDelivery] = await Promise.all([
    refused(CLAUDE_PLUGIN_DIRS_ENV),
    refused(CLAUDE_MCP_CONFIG_FLAG),
    claudeMcpServersDelivery(check)
  ])
  return {
    refused: {
      envToDelete: pluginDirsEnvRefused ? [CLAUDE_PLUGIN_DIRS_ENV.option] : [],
      mcpConfig: mcpConfigRefused
    },
    mcpServersDelivery,
    promptSuggestions: suggests,
    thinkingDisplayArgs: thinks ? THINKING_DISPLAY_ARGS : {},
    visuals: visuals ? { visuals, pluginDir: loadsPlugins ? visuals.skill.pluginDir : null } : null
  }
}
