import { parseCodexModelId } from '#shared/agent-session/options/model-catalog/codex-provider-model'
import { extractString } from '../../shared/text/trimmed-string'

// thread/fork does not inherit the parent's model; without one the copy is saved and
// later resumed on the config default. The source chat keeps its thread's provider
// (resume and turn/start only override the model), so the fork takes that provider too.
export function codexForkModelOverrides(
  selectedModel: string | undefined,
  sourceThread: Record<string, unknown> | null | undefined
): { model?: string; modelProvider?: string } {
  const selected = parseCodexModelId(extractString(selectedModel) ?? '')
  const model = selected.model || extractString(sourceThread?.model)
  const modelProvider = selected.provider ?? extractString(sourceThread?.modelProvider)
  return model ? { model, ...(modelProvider ? { modelProvider } : {}) } : {}
}
