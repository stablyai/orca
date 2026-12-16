import { homedir } from 'node:os'
import { posix, win32 } from 'node:path'
import { StructuredAgentArgumentsError } from '../native-chat/agent-launch/structured-agent-arguments-error'

const DEFAULT_DSH_ACP_PROFILE = 'acp'
const DSH_ARGUMENT_AGENT = 'DeepSeek Harness' as const

// Dropped flags that always consume the following token, so their value is never parsed as a flag.
const DROPPED_REQUIRED_VALUE_FLAGS = new Set([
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

export type DshUserLaunchArgsSelection = {
  profile?: string
  patches: string[]
}

export type DshResolvedLaunchArgsSelection = {
  profile: string
  hasExplicitProfile: boolean
  patches: string[]
}

export function dshUserHome(
  env: Readonly<Record<string, string | undefined>>,
  platform: NodeJS.Platform = process.platform
): string {
  const configured =
    platform === 'win32'
      ? env.USERPROFILE?.trim() || env.HOME?.trim()
      : env.HOME?.trim() || env.USERPROFILE?.trim()
  return configured || homedir()
}

function expandHomePath(
  value: string,
  homePath: string | undefined,
  platform: NodeJS.Platform
): string {
  if (!homePath) {
    return value
  }
  if (value === '~') {
    return homePath
  }
  if (value.startsWith('~/') || (platform === 'win32' && value.startsWith('~\\'))) {
    const pathApi = platform === 'win32' ? win32 : posix
    return pathApi.join(homePath, value.slice(2))
  }
  return value
}

function resolvePatchPath(
  rawValue: string,
  homePath: string | undefined,
  cwd: string | undefined,
  platform: NodeJS.Platform
): string {
  const expanded = expandHomePath(rawValue, homePath, platform)
  if (!cwd) {
    return expanded
  }
  const pathApi = platform === 'win32' ? win32 : posix
  return pathApi.isAbsolute(expanded) ? expanded : pathApi.resolve(cwd, expanded)
}

function isValidDshAcpProfileName(profile: string): boolean {
  if (!profile || profile === '.' || profile === '..') {
    return false
  }
  // `@deepseek-ai/dsh` `rejectElectronProfile` rejects `desktop`; reject path separators too.
  if (profile.toLowerCase() === 'desktop') {
    return false
  }
  return !/[/\\\0]/.test(profile)
}

/** Extracts safe `dsh` launcher flags (`--profile` and repeatable `--patch`) from saved Arguments. */
export function parseDshUserLaunchArgs(
  tokens: readonly string[],
  options: {
    homePath?: string
    cwd?: string
    platform?: NodeJS.Platform
  } = {}
): DshUserLaunchArgsSelection {
  const { homePath, cwd, platform = process.platform } = options
  let profile: string | undefined
  const patches: string[] = []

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
    if (DROPPED_REQUIRED_VALUE_FLAGS.has(rawOption)) {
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
    if (!rawValue || !rawValue.trim()) {
      throw new StructuredAgentArgumentsError(DSH_ARGUMENT_AGENT, rawOption, 'missingValue')
    }
    if (rawOption === '--profile') {
      if (profile !== undefined) {
        throw new StructuredAgentArgumentsError(DSH_ARGUMENT_AGENT, '--profile', 'multipleValues')
      }
      const trimmed = rawValue.trim()
      if (!isValidDshAcpProfileName(trimmed)) {
        throw new StructuredAgentArgumentsError(
          DSH_ARGUMENT_AGENT,
          '--profile',
          'unsupportedOption'
        )
      }
      profile = trimmed
      continue
    }
    // Keep the original operand verbatim so quoted filenames with leading/trailing spaces stay intact.
    patches.push(resolvePatchPath(rawValue, homePath, cwd, platform))
  }

  return { ...(profile !== undefined ? { profile } : {}), patches }
}

export function resolveDshUserLaunchArgs(
  tokens: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  cwd?: string,
  platform: NodeJS.Platform = process.platform
): string[] {
  const homePath = dshUserHome(env, platform)
  const { profile, patches } = parseDshUserLaunchArgs(tokens, {
    homePath,
    cwd: cwd ?? homePath,
    platform
  })
  return [
    ...(profile !== undefined ? ['--profile', profile] : []),
    ...patches.flatMap((patch) => ['--patch', patch])
  ]
}

/** Reads profile and patch overlays from canonical DSH launch argv. */
export function readDshLaunchArgsSelection(
  args?: readonly string[]
): DshResolvedLaunchArgsSelection {
  if (!args || args.length === 0) {
    return { profile: DEFAULT_DSH_ACP_PROFILE, hasExplicitProfile: false, patches: [] }
  }
  let profile: string | undefined
  const patches: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]
    if (token === '--') {
      break
    }
    if (token === '--profile') {
      const value = args[index + 1]?.trim()
      if (value) {
        profile ??= value
        index += 1
      }
      continue
    }
    if (token?.startsWith('--profile=')) {
      const value = token.slice('--profile='.length).trim()
      if (value) {
        profile ??= value
      }
      continue
    }
    if (token === '--patch') {
      const value = args[index + 1]
      if (value && value.trim()) {
        patches.push(value)
        index += 1
      }
      continue
    }
    if (token?.startsWith('--patch=')) {
      const value = token.slice('--patch='.length)
      if (value.trim()) {
        patches.push(value)
      }
    }
  }
  return {
    profile: profile ?? DEFAULT_DSH_ACP_PROFILE,
    hasExplicitProfile: profile !== undefined,
    patches
  }
}
