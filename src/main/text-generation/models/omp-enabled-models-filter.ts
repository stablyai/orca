import { matchesGlob } from 'node:path'
import type { CommitMessageModel } from '../../../shared/source-control/ai/generation/commit-message-agent-spec'

/** OMP's enabledModels globs: case-insensitive over provider/id and the bare id; provider/* takes its whole provider. */
function matchesEnabledPattern(model: CommitMessageModel, rawPattern: string): boolean {
  const pattern = rawPattern.trim().toLowerCase()
  if (!pattern) {
    return false
  }
  const selector = model.id.toLowerCase()
  const provider = (model.description ?? selector.split('/', 1)[0] ?? '').toLowerCase()
  const bareId =
    provider && selector.startsWith(`${provider}/`) ? selector.slice(provider.length + 1) : selector
  const providerOnly = /^([a-z0-9][a-z0-9._-]*)\/\*$/.exec(pattern)?.[1]
  if (providerOnly !== undefined && providerOnly === provider) {
    return true
  }
  const full = provider ? `${provider}/${bareId}` : selector
  return matchesGlob(full, pattern) || matchesGlob(bareId, pattern)
}

/** Applies OMP's effective enabledModels patterns; no patterns keeps the full listing. */
export function filterOmpModelsByEnabledModels<T extends CommitMessageModel>(
  models: readonly T[],
  patterns: readonly string[]
): T[] {
  if (patterns.length === 0) {
    return [...models]
  }
  return models.filter((model) => patterns.some((pattern) => matchesEnabledPattern(model, pattern)))
}
