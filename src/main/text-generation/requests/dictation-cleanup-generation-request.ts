import {
  buildDictationCleanupPrompt,
  sanitizeDictationCleanupOutput
} from '../../../shared/speech/dictation/dictation-cleanup'
import type { DictationTerm } from '../../../shared/speech/dictation/dictation-dictionary'
import { renderSourceControlActionCommandTemplate } from '../../../shared/source-control/ai/recipes/source-control-ai-actions'
import type { ResolvedSourceControlAiGenerationParams } from '../../../shared/source-control/ai/source-control-ai-operation-resolution'
import type { VoiceSettings } from '../../../shared/speech/speech-types'
import {
  textGenerationFailure,
  textGenerationFailureCodeFields,
  type TextGenerationFailureFields
} from '../../../shared/text-generation/text-generation-failure-copy'
import { runGenerationRequest } from '../agent-generation-request'
import { spawnSourceControlAgent } from '../execution/source-control-agent-launch'
import type { CommitMessageGenerationTarget } from '../source-control-text-generation-types'

export type GenerateDictationCleanupResult =
  | { success: true; text: string; agentLabel?: string }
  | ({ success: false; canceled?: boolean } & TextGenerationFailureFields)

export async function generateDictationCleanup(input: {
  text: string
  voice: VoiceSettings | undefined
  terms: readonly DictationTerm[]
  params: ResolvedSourceControlAiGenerationParams
  target: CommitMessageGenerationTarget
  /** Read again right before the agent starts, so a rule that arrives meanwhile stops it. */
  shouldExecute?: () => boolean
}): Promise<GenerateDictationCleanupResult> {
  const basePrompt = buildDictationCleanupPrompt(input)
  const result = await runGenerationRequest({
    params: input.params,
    prompt: renderSourceControlActionCommandTemplate(
      input.params.commandInputTemplate ?? '{basePrompt}',
      { basePrompt }
    ),
    target: input.target,
    operation: 'dictation-cleanup',
    spawnAgent: spawnSourceControlAgent,
    shouldExecute: input.shouldExecute
  })
  if (!result.success) {
    return {
      success: false,
      error: result.error,
      canceled: result.canceled,
      ...textGenerationFailureCodeFields(result)
    }
  }
  const text = sanitizeDictationCleanupOutput(result.rawOutput)
  return text
    ? { success: true, text, agentLabel: result.agentLabel }
    : {
        success: false,
        ...textGenerationFailure('dictationReturnedNoText', {
          agent: result.agentLabel ?? input.params.agentId
        })
      }
}
