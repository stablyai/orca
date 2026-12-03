import type {
  NativeChatVisualsLaunch,
  PrepareNativeChatVisuals
} from '../../../native-chat/conversation-files/native-chat-visuals-delivery'
import {
  CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
  CLAUDE_CLI_FLAG_PROBE_KILL_AFTER_MS,
  CLAUDE_MCP_CONFIG_FLAG,
  CLAUDE_PLUGIN_DIR_FLAG,
  CLAUDE_PLUGIN_DIRS_ENV,
  CLAUDE_PROMPT_SUGGESTIONS_PAUSE_CONTROL,
  CLAUDE_SYSTEM_PROMPT_SNAPSHOT,
  CLAUDE_THINKING_DISPLAY_FLAG,
  type ClaudeCliFlag,
  type ClaudeCliFlagFact,
  type ClaudeCliFlagSupport,
  type ClaudeCliLaunch
} from '../../cli-capabilities/claude-cli-flag-support'

const THINKING_DISPLAY_ARGS: Readonly<Record<string, string>> = { 'thinking-display': 'summarized' }

export type ClaudeLaunchFlags = {
  /** Show thinking text without enabling thinking for users who disabled it. */
  thinkingDisplayArgs: Readonly<Record<string, string>>
  visuals: { visuals: NativeChatVisualsLaunch; pluginDir: string | null } | null
  /** The host's setting allows suggestions and the CLI is new enough to be told to pause them. */
  promptSuggestions: boolean
  refreshStandingInstructions: boolean
  /** Managed settings refused these at an earlier start, so this one leaves them out. */
  refused: { envToDelete: string[]; mcpConfig: boolean }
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
  launch: ClaudeCliLaunch,
  isBotHome = false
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
  // Unproven support stays off: each suggestion is a model request, and an older CLI can't pause one.
  const suggests =
    deps.promptSuggestions?.() === true &&
    (await check(
      CLAUDE_PROMPT_SUGGESTIONS_PAUSE_CONTROL,
      CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
      false
    )) === 'supported'
  const refused = async (flag: ClaudeCliFlag) =>
    (await check(flag, CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS, false)) === 'unsupported'
  return {
    refused: {
      envToDelete: (await refused(CLAUDE_PLUGIN_DIRS_ENV)) ? [CLAUDE_PLUGIN_DIRS_ENV.option] : [],
      mcpConfig: await refused(CLAUDE_MCP_CONFIG_FLAG)
    },
    promptSuggestions: suggests,
    refreshStandingInstructions:
      isBotHome &&
      (await check(CLAUDE_SYSTEM_PROMPT_SNAPSHOT, CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS, false)) ===
        'supported',
    thinkingDisplayArgs: thinks ? THINKING_DISPLAY_ARGS : {},
    visuals: visuals ? { visuals, pluginDir: loadsPlugins ? visuals.skill.pluginDir : null } : null
  }
}
