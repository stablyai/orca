export type PackageSubpathMode = 'import' | 'require'
const MAX_TARGETS_PER_RULE = 16
const MAX_TARGET_LENGTH = 512
const MAX_WILDCARDS_PER_TARGET = 8
const MAX_CONDITION_DEPTH = 6
const ACTIVE_CONDITIONS = new Set(['types', 'browser', 'node', 'default'])
const ENCODED_SEP_RE = /%(?:2f|5c)/i
const DOT_SEGMENT_RE = /^(?:\.|%2e){1,2}$/i
const ANY_MODULE_CONDITIONS: readonly string[] = ['import', 'require']

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function hasForbiddenSegments(text: string): boolean {
  return (
    text.includes('\0') ||
    text.includes('\\') ||
    ENCODED_SEP_RE.test(text) ||
    text.split('/').some((seg) => DOT_SEGMENT_RE.test(seg))
  )
}

function isSafeLocalTarget(target: string): boolean {
  return (
    target.length <= MAX_TARGET_LENGTH &&
    target.startsWith('./') &&
    target.split('*').length - 1 <= MAX_WILDCARDS_PER_TARGET &&
    !hasForbiddenSegments(target.slice(2))
  )
}

/** Collects a rule's `./` targets with `mode`'s branch first and the other module branch as lower-priority fallbacks, unless `mode` is explicitly excluded with `null`. */
export function collectRuleTargets(rawTarget: unknown, mode: PackageSubpathMode): string[] {
  const targets: string[] = []
  if (!collectLocalTargets(rawTarget, targets, [mode])) {
    collectLocalTargets(rawTarget, targets, ANY_MODULE_CONDITIONS)
  }
  return targets
}

/** Collects `./` targets in Node condition order; array entries skip `null` fallbacks and keys after `default` are ignored. */
function collectLocalTargets(
  value: unknown,
  out: string[],
  moduleConditions: readonly string[],
  depth = 0
): boolean {
  if (value === null) {
    return true
  }
  if (depth > MAX_CONDITION_DEPTH || out.length >= MAX_TARGETS_PER_RULE) {
    return false
  }
  if (typeof value === 'string') {
    const trimmed = value.trim()
    if (isSafeLocalTarget(trimmed) && !out.includes(trimmed)) {
      out.push(trimmed)
    }
    return false
  }
  if (Array.isArray(value)) {
    const startLen = out.length
    let excluded = value.length === 0
    for (const item of value) {
      if (out.length >= MAX_TARGETS_PER_RULE) {
        break
      }
      if (collectLocalTargets(item, out, moduleConditions, depth + 1)) {
        excluded = true
      }
    }
    return excluded && out.length === startLen
  }
  if (isPlainRecord(value)) {
    const startLen = out.length
    for (const [key, child] of Object.entries(value)) {
      if (out.length >= MAX_TARGETS_PER_RULE) {
        break
      }
      if (!ACTIVE_CONDITIONS.has(key) && !moduleConditions.includes(key)) {
        continue
      }
      const excluded = collectLocalTargets(child, out, moduleConditions, depth + 1)
      if (key === 'default') {
        return excluded && out.length === startLen
      }
      if (
        excluded &&
        (key === 'types' || moduleConditions.includes(key)) &&
        out.length === startLen
      ) {
        return true
      }
    }
  }
  return false
}
