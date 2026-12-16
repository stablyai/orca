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

export type DshProfileAndPatches = {
  /** Empty string when unset or equal to the default `acp` profile. */
  profile: string
  patches: string[]
  problem?: DshProfileAndPatchesProblem
}

type ShellArgSpan = {
  value: string
  raw: string
}

/** Tokenizes shell arguments like `parseShellArgs` while retaining each word's verbatim source slice. */
function scanShellArgSpans(input: string): ShellArgSpan[] {
  const spans: ShellArgSpan[] = []
  let current = ''
  let inDouble = false
  let inSingle = false
  let wordStarted = false
  let wordStart = -1

  for (let i = 0; i < input.length; i += 1) {
    const ch = input[i]
    if (ch === '"' && !inSingle) {
      wordStart = wordStart === -1 ? i : wordStart
      wordStarted = wordStarted || inDouble
      inDouble = !inDouble
    } else if (ch === "'" && !inDouble) {
      wordStart = wordStart === -1 ? i : wordStart
      wordStarted = wordStarted || inSingle
      inSingle = !inSingle
    } else if (ch === ' ' && !inDouble && !inSingle) {
      if (wordStarted) {
        spans.push({ value: current, raw: input.slice(wordStart, i) })
        current = ''
        wordStarted = false
        wordStart = -1
      }
    } else {
      wordStart = wordStart === -1 ? i : wordStart
      current += ch
      wordStarted = true
    }
  }
  if (wordStarted) {
    spans.push({ value: current, raw: input.slice(wordStart) })
  }
  return spans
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

// Characters that require quoting on POSIX so both Orca's launcher and shell copy treat text literally.
const POSIX_QUOTE_NEEDED = /[\s"'\\$`!;&|<>()*?[\]{}#~]/

/** Encodes a token losslessly for `parseShellArgs` and the host shell (preserving POSIX backslashes and mixed quotes). */
export function quoteDshArgToken(value: string, platform?: NodeJS.Platform): string {
  if (!value) {
    return platform === 'win32' ? '""' : "''"
  }
  if (platform === 'win32') {
    if (!/[\s"']/.test(value)) {
      return value
    }
    if (!value.includes('"')) {
      return `"${value}"`
    }
    if (!value.includes("'")) {
      return `'${value}'`
    }
    return value
      .split('"')
      .map((part) => (part ? `"${part}"` : ''))
      .join("'\"'")
  }
  // Allow leading `~/` unquoted when no other shell-special character is present.
  const withoutTildePrefix = value.startsWith('~/') ? value.slice(2) : value
  if (!POSIX_QUOTE_NEEDED.test(withoutTildePrefix)) {
    return value
  }
  if (!value.includes("'")) {
    return `'${value}'`
  }
  // Split on `'` and wrap runs in single quotes + literal `'` in double quotes (lossless in POSIX and `parseShellArgs`).
  return value
    .split("'")
    .map((part) => (part ? `'${part}'` : ''))
    .join(`"'"`)
}

function encodeFlagAndOperand(
  flag: '--profile' | '--patch',
  operand: string,
  platform?: NodeJS.Platform
): string[] {
  // Hyphen-prefixed operands stay in `--flag=value` form so the reader never treats them as a next flag.
  if (operand.startsWith('-')) {
    return [quoteDshArgToken(`${flag}=${operand}`, platform)]
  }
  return [flag, quoteDshArgToken(operand, platform)]
}

/** Parses `--profile` and repeatable `--patch` overlays from saved DSH Arguments. */
export function readDshProfileAndPatches(argsText: string): DshProfileAndPatches {
  const spans = scanShellArgSpans(argsText)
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

  const normalizedProfile =
    profile === undefined || profile === DSH_DEFAULT_ACP_PROFILE ? '' : profile
  return {
    profile: normalizedProfile,
    patches,
    ...(problem ? { problem } : {})
  }
}

/** Rewrites only `--profile` and `--patch` flags in saved Arguments while preserving untouched tokens verbatim. */
export function updateDshProfileAndPatches(
  argsText: string,
  next: {
    profile: string
    patches: readonly string[]
  },
  platform?: NodeJS.Platform
): string {
  const spans = scanShellArgSpans(argsText)
  const keptRaw: string[] = []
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
      if (separator === -1) {
        const following = spans[index + 1]
        if (following !== undefined && !following.value.startsWith('-')) {
          index += 1
        }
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

  const normalizedProfile = next.profile.trim()
  const overlayRaw: string[] = []
  if (normalizedProfile && normalizedProfile !== DSH_DEFAULT_ACP_PROFILE) {
    overlayRaw.push(...encodeFlagAndOperand('--profile', normalizedProfile, platform))
  }
  for (const patch of next.patches) {
    if (!patch.trim()) {
      continue
    }
    const reused = existingPatchRawByValue.get(patch)?.shift()
    if (reused) {
      overlayRaw.push(...reused)
    } else {
      overlayRaw.push(...encodeFlagAndOperand('--patch', patch, platform))
    }
  }
  return [...overlayRaw, ...keptRaw].join(' ')
}

export function setDshProfileArg(
  argsText: string,
  profile: string,
  platform?: NodeJS.Platform
): string {
  const current = readDshProfileAndPatches(argsText)
  return updateDshProfileAndPatches(argsText, { profile, patches: current.patches }, platform)
}

export function addDshPatchArg(
  argsText: string,
  patch: string,
  platform?: NodeJS.Platform
): string {
  const current = readDshProfileAndPatches(argsText)
  if (!patch.trim()) {
    return argsText
  }
  const patches = current.patches.includes(patch) ? current.patches : [...current.patches, patch]
  return updateDshProfileAndPatches(argsText, { profile: current.profile, patches }, platform)
}

/** Removes the matching `(targetPatch, occurrence)` in the latest list; returns `argsText` unchanged if absent. */
export function removeDshPatchArg(
  argsText: string,
  targetPatch: string,
  occurrence = 1,
  platform?: NodeJS.Platform
): string {
  const current = readDshProfileAndPatches(argsText)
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
  return updateDshProfileAndPatches(argsText, { profile: current.profile, patches }, platform)
}
