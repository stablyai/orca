import { parseCodexModelId } from '../../../../shared/agent-session/options/model-catalog/codex-provider-model'

/** A model override cannot change the provider of an open Codex thread. */
export function codexThreadModel(id: string, selectedModelProvider: string | undefined): string {
  const selection = parseCodexModelId(id)
  if (selection.provider !== selectedModelProvider) {
    throw new Error('Start a new Codex chat to use a different model provider')
  }
  return selection.model
}
