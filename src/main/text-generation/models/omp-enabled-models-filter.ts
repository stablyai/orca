import type { CommitMessageModel } from '#shared/source-control/ai/generation/commit-message-agent-spec'
import {
  compilePathSegments,
  pathSegmentsMatch,
  toWildmatchBytes
} from '../../project-groups/gitignore-glob'
import { expandGlobBraces } from './glob-brace-expansion'

type OmpModelNames = {
  selector: string
  provider: string
  bareId: string
  label: string
  paths: string[][]
}

const THINKING_SUFFIX = /:(?:inherit|off|minimal|low|medium|high|xhigh|max|persistent|auto)$/
// As in OMP, only these are tried as part of a model's own id first, so such a glob can run twice.
const LITERAL_FIRST_SUFFIX = /:(?:max|auto)$/
const WILDCARD = /[*?[{]/
// Bun.Glob syntax the matcher below lacks: a leading `!` and groups such as `@(a|b)`.
const UNSUPPORTED_GLOB = /^!|[!@?*+]\(/
// Models x globs x length after a glob's first wildcard: caps how long a repo's config can block main.
const MATCH_WORK_LIMIT = 50_000

function ompModelNames(model: CommitMessageModel): OmpModelNames {
  const selector = model.id.toLowerCase()
  const provider = (model.description ?? selector.split('/', 1)[0]).toLowerCase()
  const bareId = selector.startsWith(`${provider}/`)
    ? selector.slice(provider.length + 1)
    : selector
  const paths = [selector, bareId].map((name) => toWildmatchBytes(name).split('/'))
  return { selector, provider, bareId, label: model.label.toLowerCase(), paths }
}

/** Matches provider/id and the bare id; `provider/*` also takes ids that contain a slash. */
function globMatcher(globs: string[]): (names: OmpModelNames) => boolean {
  const providerOnly = new Set(
    globs
      .map((glob) => /^([a-z0-9][a-z0-9._-]*)\/\*$/.exec(glob)?.[1])
      .filter((provider): provider is string => provider !== undefined)
  )
  const compiled = globs.map((glob) => compilePathSegments(toWildmatchBytes(glob)))
  return ({ provider, paths }) =>
    providerOnly.has(provider) ||
    compiled.some((segments) => paths.some((path) => pathSegmentsMatch(segments, path, true)))
}

/** OMP's readings of one pattern, most literal first; the first that matches any model wins. */
function patternReadings(
  pattern: string,
  globs: string[],
  providers: ReadonlySet<string>
): ((names: OmpModelNames) => boolean)[] {
  const base = pattern.replace(THINKING_SUFFIX, '')
  if (WILDCARD.test(pattern)) {
    const baseGlobs = globs.map((glob) => glob.replace(THINKING_SUFFIX, ''))
    return (LITERAL_FIRST_SUFFIX.test(pattern) ? [globs, baseGlobs] : [baseGlobs]).map(globMatcher)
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

/**
 * Applies OMP's enabledModels. A pattern that names no listed model (a role, a typo), can't be read
 * here, or takes too much work keeps every model.
 */
export function filterOmpModelsByEnabledModels(
  models: CommitMessageModel[],
  patterns: readonly string[]
): CommitMessageModel[] {
  const rows = models.map((model) => ({ model, names: ompModelNames(model) }))
  const providers = new Set(rows.map(({ names }) => names.provider))
  const enabled = new Set<CommitMessageModel>()
  let work = MATCH_WORK_LIMIT / Math.max(1, models.length)
  for (const pattern of patterns.map((entry) => entry.trim().toLowerCase()).filter(Boolean)) {
    const isGlob = WILDCARD.test(pattern)
    const runs = isGlob && LITERAL_FIRST_SUFFIX.test(pattern) ? 2 : 1
    const cost = runs * (1 + (isGlob ? pattern.length - pattern.search(/[*?[{\\]/) : 0))
    if (UNSUPPORTED_GLOB.test(pattern) || cost > work) {
      return models
    }
    const globs = isGlob ? expandGlobBraces(pattern, Math.floor(work / cost)) : [pattern]
    if (!globs) {
      return models
    }
    work -= cost * globs.length
    const matched = patternReadings(pattern, globs, providers)
      .map((matches) => rows.filter(({ names }) => matches(names)))
      .find((found) => found.length > 0)
    if (!matched) {
      return models
    }
    matched.forEach(({ model }) => enabled.add(model))
  }
  return enabled.size > 0 ? models.filter((model) => enabled.has(model)) : models
}
