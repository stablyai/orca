import { parseShellArgs } from '../../shell-args'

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

/** Quotes a token only when spaces or quotes would split or alter it in `parseShellArgs`. */
export function quoteDshArgToken(value: string): string {
  if (!value) {
    return '""'
  }
  if (!/[\s"']/.test(value)) {
    return value
  }
  if (!value.includes('"')) {
    return `"${value}"`
  }
  if (!value.includes("'")) {
    return `'${value}'`
  }
  return `"${value.replaceAll('"', "'")}"`
}

/** Parses `--profile` and repeatable `--patch` overlays from saved DSH Arguments. */
export function readDshProfileAndPatches(argsText: string): DshProfileAndPatches {
  const tokens = parseShellArgs(argsText)
  let profile: string | undefined
  const patches: string[] = []
  let problem: DshProfileAndPatchesProblem | undefined

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      break
    }
    if (!token || !token.startsWith('-') || token === '-') {
      continue
    }
    const separator = token.indexOf('=')
    const rawOption = separator === -1 ? token : token.slice(0, separator)
    if (VALUE_TAKING_NON_OVERLAY_FLAGS.has(rawOption)) {
      if (separator === -1 && index + 1 < tokens.length) {
        index += 1
      }
      continue
    }
    if (rawOption !== '--profile' && rawOption !== '--patch') {
      continue
    }
    const next = tokens[index + 1]
    const rawValue =
      separator === -1
        ? next && !next.startsWith('-')
          ? tokens[++index]
          : ''
        : token.slice(separator + 1)
    const trimmed = rawValue?.trim() ?? ''
    if (!trimmed) {
      problem ??= rawOption === '--profile' ? 'missingProfileValue' : 'missingPatchValue'
      continue
    }
    if (rawOption === '--profile') {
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
    patches.push(trimmed)
  }

  const normalizedProfile =
    profile === undefined || profile === DSH_DEFAULT_ACP_PROFILE ? '' : profile
  return {
    profile: normalizedProfile,
    patches,
    ...(problem ? { problem } : {})
  }
}

/** Rewrites only `--profile` and `--patch` flags in saved Arguments while preserving all other tokens. */
export function updateDshProfileAndPatches(
  argsText: string,
  next: {
    profile: string
    patches: readonly string[]
  }
): string {
  const tokens = parseShellArgs(argsText)
  const kept: string[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      kept.push(...tokens.slice(index))
      break
    }
    const separator = token.indexOf('=')
    const rawOption = separator === -1 ? token : token.slice(0, separator)
    if (VALUE_TAKING_NON_OVERLAY_FLAGS.has(rawOption)) {
      kept.push(token)
      if (separator === -1 && index + 1 < tokens.length) {
        kept.push(tokens[++index]!)
      }
      continue
    }
    if (rawOption === '--profile' || rawOption === '--patch') {
      if (separator === -1) {
        const following = tokens[index + 1]
        if (following !== undefined && !following.startsWith('-')) {
          index += 1
        }
      }
      continue
    }
    kept.push(token)
  }

  const normalizedProfile = next.profile.trim()
  const overlayTokens: string[] = []
  if (normalizedProfile && normalizedProfile !== DSH_DEFAULT_ACP_PROFILE) {
    overlayTokens.push('--profile', normalizedProfile)
  }
  for (const patch of next.patches) {
    const trimmed = patch.trim()
    if (trimmed) {
      overlayTokens.push('--patch', trimmed)
    }
  }
  return [...overlayTokens, ...kept].map(quoteDshArgToken).join(' ')
}

/** Formats the effective `dsh` ACP command line preview for Settings. */
export function formatDshAcpChatCommand(argsText?: string): string {
  const parsed = argsText ? readDshProfileAndPatches(argsText) : { profile: '', patches: [] }
  const profile =
    parsed.profile && validateDshProfileName(parsed.profile) === null
      ? parsed.profile
      : DSH_DEFAULT_ACP_PROFILE
  return [
    'dsh',
    '--profile',
    quoteDshArgToken(profile),
    ...parsed.patches.flatMap((patch) => ['--patch', quoteDshArgToken(patch)])
  ].join(' ')
}
