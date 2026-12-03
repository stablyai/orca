import type { Options as ClaudeAgentSdkOptions } from '@anthropic-ai/claude-agent-sdk'
import {
  CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
  type ClaudeCliFlag,
  type ClaudeCliLaunch
} from '../../cli-capabilities/claude-cli-flag-support'
import { claudeLaunchServers } from '../../../bots/bot-tools-claude'
import { botToolsOffInstruction } from '../../../bots/bot-launch-tools'
import { resolveClaudeLaunchFlags } from './claude-structured-launch-flags'
import type { SessionMcpTools } from '../../../mcp-servers/session-mcp-tools'
import type { ReadOnlySessionMode } from '../../../bots/bot-look-around-policy'
import {
  linkedSkillsSection,
  type LinkedSkillProject
} from '../../../native-chat/native-chat-skill-roots'
import {
  type ClaudeReadOnlyOptions,
  claudeReadOnlyOptions
} from '../../claude-structured-read-only-options'

const CLAUDE_SYSTEM_PROMPT_SNAPSHOT: ClaudeCliFlag = {
  option: '--system-prompt-snapshot',
  firstVersion: '2.1.332'
}

export async function resolveClaudeBotLaunchFlags(
  deps: Parameters<typeof resolveClaudeLaunchFlags>[0],
  sessionId: string,
  launch: ClaudeCliLaunch,
  isBotHome: boolean | undefined
) {
  const flags = await resolveClaudeLaunchFlags(deps, sessionId, launch)
  const refreshStandingInstructions =
    isBotHome === true &&
    (await deps.cliFlags?.check(
      CLAUDE_SYSTEM_PROMPT_SNAPSHOT,
      launch,
      CLAUDE_CACHED_FLAG_CHECK_BUDGET_MS,
      false
    )) === 'supported'
  return { ...flags, refreshStandingInstructions }
}

/** What a chat adds over the base launch: its instructions, a read-only session's limits, and a
 *  bot's own tools on top of the owner's (a read-only session gets none, nor one whose managed
 *  settings refused them). */
export async function claudeBotSessionOptions(
  basis: {
    instructions(
      linkedSkills?: string | null,
      refreshStandingInstructions?: boolean
    ): Promise<string | null>
    readOnly?: ReadOnlySessionMode | null
  },
  linked: readonly LinkedSkillProject[],
  tools: SessionMcpTools,
  { refused, refreshStandingInstructions }: Awaited<ReturnType<typeof resolveClaudeBotLaunchFlags>>
): Promise<
  Pick<ClaudeAgentSdkOptions, 'systemPrompt' | 'mcpServers' | 'mcpServersDelivery'> &
    ClaudeReadOnlyOptions
> {
  // Claude loads every linked project's skills, so the section lists none as unloaded.
  const own = await basis.instructions(linkedSkillsSection(linked, []), refreshStandingInstructions)
  // Managed settings that refuse --mcp-config would stop Claude starting; it starts without them.
  const toolsOff = tools.servers.length > 0 && refused.mcpConfig
  // Only a bot's own tools are announced off; the host list's go quietly (its settings page says why).
  const ownOff = toolsOff && tools.servers.length > tools.hostNames.size
  const instructions = ownOff
    ? [own, botToolsOffInstruction("your organization's Claude Code managed settings refuse them")]
        .filter(Boolean)
        .join('\n\n')
    : own
  return {
    ...(instructions
      ? {
          systemPrompt: {
            type: 'preset',
            preset: 'claude_code',
            append: instructions,
            ...(own && refreshStandingInstructions ? { snapshot: false } : {})
          }
        }
      : {}),
    ...(basis.readOnly ? claudeReadOnlyOptions(basis.readOnly) : {}),
    // The user's own CLI may predate reading MCP servers from initialize, the SDK's planned default.
    ...(tools.servers.length > 0 && !toolsOff
      ? { mcpServers: claudeLaunchServers(tools), mcpServersDelivery: 'argv' as const }
      : {})
  }
}
