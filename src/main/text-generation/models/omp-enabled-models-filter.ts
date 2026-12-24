import { posix } from 'node:path'
import type { CommitMessageModel } from '../../../shared/source-control/ai/generation/commit-message-agent-spec'

type OmpModelNames = { selector: string; provider: string; bareId: string; label: string }

const THINKING_SUFFIX = /:(?:inherit|off|minimal|low|medium|high|xhigh|max|persistent|auto)$/

function ompModelNames(model: CommitMessageModel): OmpModelNames {
  const selector = model.id.toLowerCase()
  const provider = (model.description ?? selector.split('/', 1)[0]).toLowerCase()
  const bareId = selector.startsWith(`${provider}/`)
    ? selector.slice(provider.length + 1)
    : selector
  return { selector, provider, bareId, label: model.label.toLowerCase() }
}

/** Matches provider/id and the bare id; `provider/*` also takes ids that contain a slash. */
function globMatcher(glob: string): (names: OmpModelNames) => boolean {
  const providerOnly = /^([a-z0-9][a-z0-9._-]*)\/\*$/.exec(glob)?.[1]
  // Compiling a glob per model is slow, so its literal start rules most of them out.
  const literalStart = /^[\w./:-]*/.exec(glob)?.[0] ?? ''
  const matches = (name: string): boolean =>
    name.startsWith(literalStart) && posix.matchesGlob(name, glob)
  return ({ selector, provider, bareId }) =>
    provider === providerOnly || matches(selector) || matches(bareId)
}

/** OMP's readings of one pattern, most literal first; the first that matches any model wins. */
function patternReadings(
  pattern: string,
  providers: ReadonlySet<string>
): ((names: OmpModelNames) => boolean)[] {
  const base = pattern.replace(THINKING_SUFFIX, '')
  if (/[*?[]/.test(pattern)) {
    // As in OMP, only `:max` and `:auto` are tried as part of a model's own id first.
    return (/:(?:max|auto)$/.test(pattern) ? [pattern, base] : [base]).map(globMatcher)
  }
  // OMP never reads provider/id as another listed provider's id, so nor may this.
  const namesProvider = providers.has(pattern.split('/', 1)[0]) && pattern.includes('/')
  const exact =
    (name: string) =>
    ({ selector, bareId }: OmpModelNames): boolean =>
      selector === name || (!namesProvider && bareId === name)
  const readings = [exact(pattern), exact(base)]
  // OMP picks one fuzzy match by usage Orca can't see, so keep all; `@` names a role or upstream.
  return /[/@]/.test(base)
    ? readings
    : [...readings, ({ bareId, label }) => bareId.includes(base) || label.includes(base)]
}

/** Applies OMP's enabledModels; a pattern that names no listed model (a role, a typo) keeps them all. */
export function filterOmpModelsByEnabledModels(
  models: CommitMessageModel[],
  patterns: readonly string[]
): CommitMessageModel[] {
  const rows = models.map((model) => ({ model, names: ompModelNames(model) }))
  const providers = new Set(rows.map(({ names }) => names.provider))
  const enabled = new Set<CommitMessageModel>()
  for (const pattern of patterns.map((entry) => entry.trim().toLowerCase()).filter(Boolean)) {
    const matched = patternReadings(pattern, providers)
      .map((matches) => rows.filter(({ names }) => matches(names)))
      .find((found) => found.length > 0)
    if (!matched) {
      return models
    }
    matched.forEach(({ model }) => enabled.add(model))
  }
  return enabled.size > 0 ? models.filter((model) => enabled.has(model)) : models
}
