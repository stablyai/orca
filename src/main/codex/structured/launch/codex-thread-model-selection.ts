import {
  codexModelProviderKey,
  isCodexProviderModelId,
  parseCodexModelId
} from '#shared/agent-session/options/model-catalog/codex-provider-model'
import type { CodexStructuredLaunch } from '../session-lifecycle/codex-structured-session-state'

/** A model override cannot change the provider of an open Codex thread. */
export function codexThreadModel(id: string, selectedModelProvider: string | undefined): string {
  const selection = parseCodexModelId(id)
  if (selection.provider !== selectedModelProvider) {
    throw new Error('Start a new Codex chat to use a different model provider')
  }
  return selection.model
}

/** A sparse submission still belongs to the provider selected for the saved thread. */
export function withCodexThreadModel(
  launch: CodexStructuredLaunch,
  requested: string | undefined
): CodexStructuredLaunch {
  const { model: saved, ...settings } = launch
  const keepsSaved =
    launch.resumeThreadId &&
    saved &&
    isCodexProviderModelId(saved) &&
    codexModelProviderKey(requested) !== codexModelProviderKey(saved)
  const model = keepsSaved ? saved : requested
  return { ...settings, ...(model ? { model } : {}) }
}
