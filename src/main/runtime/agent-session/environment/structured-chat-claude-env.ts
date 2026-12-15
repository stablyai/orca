import {
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
} from '../../../../shared/agent-accounts/claude/claude-profile-routing'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../../../shared/shell/launch/environment-overlay'

const CLAUDE_CONFIG_DIR_ENV = 'CLAUDE_CONFIG_DIR'

const CLAUDE_PROFILE_ENV_KEYS = [
  CLAUDE_CONFIG_DIR_ENV,
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
] as const

const CLAUDE_OVERRIDE_ENV_KEYS = [CLAUDE_CONFIG_DIR_ENV, CLAUDE_PROFILE_POINTER_ENV] as const

const CLAUDE_MARKER_ENV_KEYS = [
  CLAUDE_PROFILE_POINTER_ENV,
  CLAUDE_INJECTED_CONFIG_DIR_ENV,
  CLAUDE_USER_CONFIG_DIR_ENV
] as const

function normalizeEnvName(name: string, platform: NodeJS.Platform): string {
  return platform === 'win32' ? name.toUpperCase() : name
}

function deleteEnvName(
  env: Record<string, string>,
  name: string,
  platform: NodeJS.Platform
): boolean {
  const target = normalizeEnvName(name, platform)
  let removed = false
  for (const key of Object.keys(env)) {
    if (normalizeEnvName(key, platform) === target) {
      delete env[key]
      removed = true
    }
  }
  return removed
}

function appendEnvDeleteKeys(
  keys: readonly string[],
  additions: readonly string[],
  platform: NodeJS.Platform
): readonly string[] {
  const existing = new Set(keys.map((key) => normalizeEnvName(key, platform)))
  const missing = additions.filter((key) => !existing.has(normalizeEnvName(key, platform)))
  return missing.length === 0 ? keys : [...keys, ...missing]
}

function withoutEnvDeleteKeys(
  keys: readonly string[],
  written: readonly string[],
  platform: NodeJS.Platform
): readonly string[] {
  if (written.length === 0) {
    return keys
  }
  const normalized = new Set(written.map((key) => normalizeEnvName(key, platform)))
  return keys.filter((key) => !normalized.has(normalizeEnvName(key, platform)))
}

function hasEnv(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  platform: NodeJS.Platform
): boolean {
  return readEnvironmentVariable(env, name, platform) !== undefined
}

function sameEnvValue(a: string, b: string, platform: NodeJS.Platform): boolean {
  return platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** Remove Orca's inherited Claude profile markers, restoring a user's own injected config dir on System default. */
function scrubClaudeProfileMarkers(input: {
  env: Record<string, string>
  inheritedEnvToDelete: readonly string[]
  platform: NodeJS.Platform
  preserveKeys: ReadonlySet<string>
  scrubInjectedConfigDir: boolean
}): { env: Record<string, string>; inheritedEnvToDelete: readonly string[] } {
  const { platform, preserveKeys } = input
  const isPreserved = (name: string): boolean => preserveKeys.has(normalizeEnvName(name, platform))
  const inheritedInjected =
    readEnvironmentVariable(input.env, CLAUDE_INJECTED_CONFIG_DIR_ENV, platform) ??
    readEnvironmentVariable(process.env, CLAUDE_INJECTED_CONFIG_DIR_ENV, platform)
  const inheritedUser =
    readEnvironmentVariable(input.env, CLAUDE_USER_CONFIG_DIR_ENV, platform) ??
    readEnvironmentVariable(process.env, CLAUDE_USER_CONFIG_DIR_ENV, platform)
  let nextEnv = input.env
  let changed = false
  const deleteKeys: string[] = []

  const scrub = (name: string): void => {
    if (
      isPreserved(name) ||
      (!hasEnv(nextEnv, name, platform) && !hasEnv(process.env, name, platform))
    ) {
      return
    }
    if (nextEnv === input.env) {
      nextEnv = { ...input.env }
    }
    deleteEnvName(nextEnv, name, platform)
    deleteKeys.push(name)
    changed = true
  }

  for (const key of CLAUDE_MARKER_ENV_KEYS) {
    scrub(key)
  }

  if (input.scrubInjectedConfigDir && !isPreserved(CLAUDE_CONFIG_DIR_ENV)) {
    const configDir =
      readEnvironmentVariable(nextEnv, CLAUDE_CONFIG_DIR_ENV, platform) ??
      readEnvironmentVariable(process.env, CLAUDE_CONFIG_DIR_ENV, platform)
    if (
      inheritedInjected &&
      configDir !== undefined &&
      sameEnvValue(configDir, inheritedInjected, platform)
    ) {
      if (nextEnv === input.env) {
        nextEnv = { ...input.env }
      }
      if (inheritedUser?.trim()) {
        nextEnv = overlayEnvironmentVariables(
          nextEnv,
          { [CLAUDE_CONFIG_DIR_ENV]: inheritedUser },
          platform
        )
      } else {
        deleteEnvName(nextEnv, CLAUDE_CONFIG_DIR_ENV, platform)
        deleteKeys.push(CLAUDE_CONFIG_DIR_ENV)
      }
      changed = true
    }
  }

  if (!changed) {
    return { env: input.env, inheritedEnvToDelete: input.inheritedEnvToDelete }
  }
  return {
    env: nextEnv,
    inheritedEnvToDelete: appendEnvDeleteKeys(input.inheritedEnvToDelete, deleteKeys, platform)
  }
}

/** Apply the host's selected managed Claude account env to non-Claude structured chat spawns without
 *  overwriting explicit per-agent or surviving bot/project overrides, and scrub stale PTY markers. */
export async function withSelectedClaudeEnvForOtherAgent(input: {
  agent: string
  env: Record<string, string>
  envBeforeSessionMerge: Readonly<Record<string, string>>
  inheritedEnvToDelete: readonly string[]
  explicitLaunchEnv: Readonly<Record<string, string>>
  sessionEnv: Readonly<Record<string, string>> | null
  prepareSelectedClaudeEnvForChat?: () => Promise<Readonly<Record<string, string>> | null>
  onPreparationError?: (error: unknown) => void
  platform?: NodeJS.Platform
}): Promise<{ env: Record<string, string>; inheritedEnvToDelete: readonly string[] }> {
  const platform = input.platform ?? process.platform
  if (input.agent === 'claude' || !input.prepareSelectedClaudeEnvForChat) {
    return { env: input.env, inheritedEnvToDelete: input.inheritedEnvToDelete }
  }

  const providedKeys = new Set<string>()
  for (const key of CLAUDE_PROFILE_ENV_KEYS) {
    if (hasEnv(input.explicitLaunchEnv, key, platform)) {
      providedKeys.add(normalizeEnvName(key, platform))
    } else if (
      input.sessionEnv !== null &&
      !hasEnv(input.envBeforeSessionMerge, key, platform) &&
      hasEnv(input.sessionEnv, key, platform)
    ) {
      providedKeys.add(normalizeEnvName(key, platform))
    }
  }
  const hasOverride = CLAUDE_OVERRIDE_ENV_KEYS.some((key) =>
    providedKeys.has(normalizeEnvName(key, platform))
  )
  if (hasOverride) {
    return scrubClaudeProfileMarkers({
      env: input.env,
      inheritedEnvToDelete: input.inheritedEnvToDelete,
      platform,
      preserveKeys: providedKeys,
      scrubInjectedConfigDir: !providedKeys.has(normalizeEnvName(CLAUDE_CONFIG_DIR_ENV, platform))
    })
  }

  let patch: Readonly<Record<string, string>> | null = null
  try {
    patch = await input.prepareSelectedClaudeEnvForChat()
  } catch (error) {
    input.onPreparationError?.(error)
  }
  if (patch && Object.keys(patch).length > 0) {
    const patchKeys = new Set(Object.keys(patch).map((key) => normalizeEnvName(key, platform)))
    const overlaid = overlayEnvironmentVariables(input.env, patch, platform)
    const scrubbed = scrubClaudeProfileMarkers({
      env: overlaid,
      inheritedEnvToDelete: input.inheritedEnvToDelete,
      platform,
      preserveKeys: patchKeys,
      scrubInjectedConfigDir: !patchKeys.has(normalizeEnvName(CLAUDE_CONFIG_DIR_ENV, platform))
    })
    return {
      env: scrubbed.env,
      inheritedEnvToDelete: withoutEnvDeleteKeys(
        scrubbed.inheritedEnvToDelete,
        Object.keys(patch),
        platform
      )
    }
  }

  return scrubClaudeProfileMarkers({
    env: input.env,
    inheritedEnvToDelete: input.inheritedEnvToDelete,
    platform,
    preserveKeys: new Set(),
    scrubInjectedConfigDir: true
  })
}
