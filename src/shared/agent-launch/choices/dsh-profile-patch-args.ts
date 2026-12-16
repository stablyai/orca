import {
  quoteStartupArg,
  tokenizeStartupCommand,
  type AgentStartupShell
} from '../startup/tui-agent-startup-shell'

export const DSH_DEFAULT_ACP_PROFILE = 'acp'

const VALUE_TAKING_NON_OVERLAY_FLAGS = new Set([
  '-r',
  '--resume',
  '--from-default-profile',
  '--port',
  '--host',
  '--trusted-host',
  '--sessionId',
  '--session-id',
  '--model',
  '--provider'
])

export type DshProfileNameProblem = 'desktop' | 'invalid'

export type DshProfileAndPatchesProblem =
  | 'multipleProfiles'
  | 'desktopProfile'
  | 'invalidProfile'
  | 'missingProfileValue'
  | 'missingPatchValue'
  | 'unclosedQuote'

export type DshProfileAndPatches = {
  /** Explicit `--profile` value, or empty string when unset. */
  profile: string
  patches: string[]
  problem?: DshProfileAndPatchesProblem
}

type ArgSpan = {
  value: string
  raw: string
}

/** Tokenizes arguments with Orca's target-shell startup tokenizer and keeps each token's verbatim source slice. */
function scanDshArgSpans(
  input: string,
  shell: AgentStartupShell
): { ok: true; spans: ArgSpan[] } | { ok: false } {
  const tokenized = tokenizeStartupCommand(input, shell)
  if (!tokenized.ok) {
    return { ok: false }
  }
  return {
    ok: true,
    spans: tokenized.tokens.map((value, index) => {
      const span = tokenized.spans[index]!
      return { value, raw: input.slice(span.start, span.end) }
    })
  }
}

export function validateDshProfileName(value: string): DshProfileNameProblem | null {
  const trimmed = value.trim()
  if (!trimmed) {
    return null
  }
  if (trimmed.toLowerCase() === 'desktop') {
    return 'desktop'
  }
  if (trimmed === '.' || trimmed === '..' || /[/\\\0]/.test(trimmed)) {
    return 'invalid'
  }
  return null
}

// Conservative bare-token allowlists; anything outside delegates to Orca's shell-safe `quoteStartupArg`.
const SAFE_BARE_POSIX_TOKEN = /^[A-Za-z0-9._/@:+=,-]+$/
const SAFE_BARE_WINDOWS_TOKEN = /^[A-Za-z0-9._/\\:+-]+$/

/** Encodes a literal token safely for both Orca's startup tokenizer and clipboard paste in the target shell. */
export function quoteDshArgToken(value: string, shell: AgentStartupShell = 'posix'): string {
  if (!value) {
    return quoteStartupArg(value, shell)
  }
  if (shell === 'posix') {
    const withoutTildePrefix = value.startsWith('~/') ? value.slice(2) : value
    if (withoutTildePrefix && SAFE_BARE_POSIX_TOKEN.test(withoutTildePrefix)) {
      return value
    }
    return quoteStartupArg(value, 'posix')
  }
  if (SAFE_BARE_WINDOWS_TOKEN.test(value)) {
    return value
  }
  return quoteStartupArg(value, shell)
}

function encodeFlagAndOperand(
  flag: '--profile' | '--patch',
  operand: string,
  shell: AgentStartupShell
): string[] {
  // Hyphen-prefixed operands stay in `--flag=value` form so the reader never treats them as a next flag.
  if (operand.startsWith('-')) {
    return [quoteDshArgToken(`${flag}=${operand}`, shell)]
  }
  return [flag, quoteDshArgToken(operand, shell)]
}

/** Parses `--profile` and repeatable `--patch` overlays from saved DSH Arguments using the target host shell. */
export function readDshProfileAndPatches(
  argsText: string,
  shell: AgentStartupShell = 'posix'
): DshProfileAndPatches {
  const scanned = scanDshArgSpans(argsText, shell)
  if (!scanned.ok) {
    return { profile: '', patches: [], problem: 'unclosedQuote' }
  }
  const { spans } = scanned
  let profile: string | undefined
  const patches: string[] = []
  let problem: DshProfileAndPatchesProblem | undefined

  for (let index = 0; index < spans.length; index += 1) {
    const token = spans[index]!.value
    if (token === '--') {
      break
    }
    if (!token || !token.startsWith('-') || token === '-') {
      continue
    }
    const separator = token.indexOf('=')
    const rawOption = separator === -1 ? token : token.slice(0, separator)
    if (VALUE_TAKING_NON_OVERLAY_FLAGS.has(rawOption)) {
      if (separator === -1 && index + 1 < spans.length) {
        index += 1
      }
      continue
    }
    if (rawOption !== '--profile' && rawOption !== '--patch') {
      continue
    }
    const next = spans[index + 1]?.value
    const rawValue =
      separator === -1
        ? next && !next.startsWith('-')
          ? spans[++index]!.value
          : ''
        : token.slice(separator + 1)
    if (!rawValue || !rawValue.trim()) {
      problem ??= rawOption === '--profile' ? 'missingProfileValue' : 'missingPatchValue'
      continue
    }
    if (rawOption === '--profile') {
      const trimmed = rawValue.trim()
      if (profile !== undefined) {
        problem ??= 'multipleProfiles'
        continue
      }
      const nameProblem = validateDshProfileName(trimmed)
      if (nameProblem === 'desktop') {
        problem ??= 'desktopProfile'
      } else if (nameProblem === 'invalid') {
        problem ??= 'invalidProfile'
      }
      profile = trimmed
      continue
    }
    patches.push(rawValue)
  }

  return {
    profile: profile ?? '',
    patches,
    ...(problem ? { problem } : {})
  }
}

/** Rewrites `--patch` (and optionally `--profile` when provided) while preserving untouched tokens verbatim. */
export function updateDshProfileAndPatches(
  argsText: string,
  next: {
    /** Pass `undefined` on patch-only edits to preserve any existing `--profile` flag verbatim. */
    profile?: string
    patches: readonly string[]
  },
  shell: AgentStartupShell = 'posix'
): string {
  const scanned = scanDshArgSpans(argsText, shell)
  if (!scanned.ok) {
    return argsText
  }
  const { spans } = scanned
  const keptRaw: string[] = []
  const existingProfileRaw: string[] = []
  const existingPatchRawByValue = new Map<string, string[][]>()

  for (let index = 0; index < spans.length; index += 1) {
    const span = spans[index]!
    const token = span.value
    if (token === '--') {
      keptRaw.push(...spans.slice(index).map((item) => item.raw))
      break
    }
    const separator = token.indexOf('=')
    const rawOption = separator === -1 ? token : token.slice(0, separator)
    if (VALUE_TAKING_NON_OVERLAY_FLAGS.has(rawOption)) {
      keptRaw.push(span.raw)
      if (separator === -1 && index + 1 < spans.length) {
        keptRaw.push(spans[++index]!.raw)
      }
      continue
    }
    if (rawOption === '--profile') {
      const consumed: string[] = [span.raw]
      if (separator === -1) {
        const following = spans[index + 1]
        if (following !== undefined && !following.value.startsWith('-')) {
          consumed.push(following.raw)
          index += 1
        }
      }
      if (next.profile === undefined) {
        existingProfileRaw.push(...consumed)
      }
      continue
    }
    if (rawOption === '--patch') {
      const recordPatch = (value: string, rawTokens: string[]): void => {
        const list = existingPatchRawByValue.get(value) ?? []
        list.push(rawTokens)
        existingPatchRawByValue.set(value, list)
      }
      if (separator === -1) {
        const following = spans[index + 1]
        if (following !== undefined && !following.value.startsWith('-')) {
          recordPatch(following.value, [span.raw, following.raw])
          index += 1
        }
      } else {
        recordPatch(token.slice(separator + 1), [span.raw])
      }
      continue
    }
    keptRaw.push(span.raw)
  }

  const overlayRaw: string[] = []
  if (next.profile === undefined) {
    overlayRaw.push(...existingProfileRaw)
  } else {
    const normalizedProfile = next.profile.trim()
    if (normalizedProfile) {
      overlayRaw.push(...encodeFlagAndOperand('--profile', normalizedProfile, shell))
    }
  }
  for (const patch of next.patches) {
    if (!patch.trim()) {
      continue
    }
    const reused = existingPatchRawByValue.get(patch)?.shift()
    if (reused) {
      overlayRaw.push(...reused)
    } else {
      overlayRaw.push(...encodeFlagAndOperand('--patch', patch, shell))
    }
  }
  return [...overlayRaw, ...keptRaw].join(' ')
}

export function setDshProfileArg(
  argsText: string,
  profile: string,
  shell: AgentStartupShell = 'posix'
): string {
  const current = readDshProfileAndPatches(argsText, shell)
  if (current.problem === 'unclosedQuote') {
    return argsText
  }
  return updateDshProfileAndPatches(argsText, { profile, patches: current.patches }, shell)
}

export function addDshPatchArg(
  argsText: string,
  patch: string,
  shell: AgentStartupShell = 'posix'
): string {
  const current = readDshProfileAndPatches(argsText, shell)
  if (current.problem === 'unclosedQuote' || !patch.trim()) {
    return argsText
  }
  const patches = current.patches.includes(patch) ? current.patches : [...current.patches, patch]
  return updateDshProfileAndPatches(argsText, { patches }, shell)
}

/** Removes the matching `(targetPatch, occurrence)` in the latest list; returns `argsText` unchanged if absent. */
export function removeDshPatchArg(
  argsText: string,
  targetPatch: string,
  occurrence = 1,
  shell: AgentStartupShell = 'posix'
): string {
  const current = readDshProfileAndPatches(argsText, shell)
  if (current.problem === 'unclosedQuote') {
    return argsText
  }
  let seen = 0
  const matchIndex = current.patches.findIndex((patch) => {
    if (patch === targetPatch) {
      seen += 1
      return seen === occurrence
    }
    return false
  })
  if (matchIndex === -1) {
    return argsText
  }
  const patches = current.patches.filter((_, index) => index !== matchIndex)
  return updateDshProfileAndPatches(argsText, { patches }, shell)
}
