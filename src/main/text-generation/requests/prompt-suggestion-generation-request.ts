import {
  buildPromptSuggestionPrompt,
  sanitizeGeneratedPromptSuggestion,
  type PromptSuggestionContext
} from '../../../shared/source-control/ai/generation/prompt-suggestion-generation'
import { renderSourceControlActionCommandTemplate } from '../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { ResolvedSourceControlAiGenerationParams } from '../../../shared/source-control/ai/source-control-ai-operation-resolution'
import { runGenerationRequest } from '../agent-generation-request'
import { spawnSourceControlAgent } from '../execution/source-control-agent-launch'
import type { CommitMessageGenerationTarget } from '../source-control-text-generation-types'

export type GeneratePromptSuggestionResult =
  | { success: true; suggestion: string; agentLabel?: string }
  | { success: false; error: string; canceled?: boolean }

export async function generatePromptSuggestion(input: {
  context: PromptSuggestionContext
  params: ResolvedSourceControlAiGenerationParams
  target: CommitMessageGenerationTarget
  shouldExecute?: () => boolean
}): Promise<GeneratePromptSuggestionResult> {
  const basePrompt = buildPromptSuggestionPrompt(input.context)
  const result = await runGenerationRequest({
    params: input.params,
    prompt: renderSourceControlActionCommandTemplate(
      input.params.commandInputTemplate ?? '{basePrompt}',
      {
        basePrompt,
        lastUserPrompt: input.context.lastUserPrompt,
        lastAssistantMessage: input.context.lastAssistantMessage
      }
    ),
    target: input.target,
    operation: 'prompt-suggestion',
    spawnAgent: spawnSourceControlAgent,
    shouldExecute: input.shouldExecute
  })
  if (!result.success) {
    return { success: false, error: result.error, canceled: result.canceled }
  }
  const suggestion = sanitizeGeneratedPromptSuggestion(result.rawOutput)
  return suggestion
    ? { success: true, suggestion, agentLabel: result.agentLabel }
    : {
        success: false,
        error: `${result.agentLabel ?? input.params.agentId} returned no suggestion.`
      }
}
