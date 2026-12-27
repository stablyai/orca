import type { McpSdkServerConfigWithInstance } from '@anthropic-ai/claude-agent-sdk'
import { BotSuggestion } from '#shared/rpc-contract/bots-look-around-params'
import { LOOK_AROUND_SUGGEST_SERVER } from '../../../bots/bot-look-around-policy'
import type { SuggestInput, SuggestOutcome } from '../../../bots/look-around/bot-look-around-state'
import { loadClaudeAgentSdk } from '../../claude-agent-sdk-loader'

/** Runs in Orca over the session's own pipe, so a Bash sandbox that blocks Orca's socket can stay on. */
export async function claudeLookAroundSuggestServer(
  suggest: (input: SuggestInput) => SuggestOutcome
): Promise<Record<string, McpSdkServerConfigWithInstance>> {
  const { createSdkMcpServer, tool } = await loadClaudeAgentSdk()
  const suggestTool = tool(
    'suggest',
    'Add one next step to the Suggestions list of the owner of this bot.',
    BotSuggestion.shape,
    async (input) => {
      const outcome = suggest(input)
      const text = outcome.ok ? `Suggested: ${outcome.suggestion.title}` : outcome.refusal
      return { content: [{ type: 'text', text }], isError: !outcome.ok }
    }
  )
  return {
    [LOOK_AROUND_SUGGEST_SERVER]: createSdkMcpServer({
      name: LOOK_AROUND_SUGGEST_SERVER,
      tools: [suggestTool],
      alwaysLoad: true
    })
  }
}
