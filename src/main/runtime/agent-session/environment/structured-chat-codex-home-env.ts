import { launchSettingsAgent } from '../../../../shared/agent-launch/cloud/cloud-chat-agent'
import {
  overlayEnvironmentVariables,
  readEnvironmentVariable
} from '../../../../shared/shell/launch/environment-overlay'

function deleteEnvName(
  env: Record<string, string>,
  name: string,
  platform: NodeJS.Platform
): boolean {
  const target = platform === 'win32' ? name.toUpperCase() : name
  let removed = false
  for (const key of Object.keys(env)) {
    if ((platform === 'win32' ? key.toUpperCase() : key) === target) {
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
  const normalize = (key: string) => (platform === 'win32' ? key.toUpperCase() : key)
  const existing = new Set(keys.map(normalize))
  const missing = additions.filter((key) => !existing.has(normalize(key)))
  return missing.length === 0 ? keys : [...keys, ...missing]
}

/** Apply the host's selected managed CODEX_HOME to non-Codex structured chat spawns without
 *  overwriting explicit per-agent or surviving bot/project overrides, and scrub stale PTY markers. */
export async function withSelectedCodexHomeForOtherAgent(input: {
  agent: string
  env: Record<string, string>
  envBeforeSessionMerge: Readonly<Record<string, string>>
  inheritedEnvToDelete: readonly string[]
  explicitLaunchEnv: Readonly<Record<string, string>>
  sessionEnv: Readonly<Record<string, string>> | null
  prepareSelectedCodexHomeForChat?: () => Promise<string | null>
  onPreparationError?: (error: unknown) => void
  platform?: NodeJS.Platform
}): Promise<{ env: Record<string, string>; inheritedEnvToDelete: readonly string[] }> {
  const platform = input.platform ?? process.platform
  if (launchSettingsAgent(input.agent) === 'codex' || !input.prepareSelectedCodexHomeForChat) {
    return { env: input.env, inheritedEnvToDelete: input.inheritedEnvToDelete }
  }
  const hasExplicitAgentOverride =
    readEnvironmentVariable(input.explicitLaunchEnv, 'CODEX_HOME', platform) !== undefined
  const hasSurvivingSessionOverride =
    input.sessionEnv !== null &&
    readEnvironmentVariable(input.envBeforeSessionMerge, 'CODEX_HOME', platform) === undefined &&
    readEnvironmentVariable(input.sessionEnv, 'CODEX_HOME', platform) !== undefined
  if (hasExplicitAgentOverride || hasSurvivingSessionOverride) {
    const hasMarker =
      readEnvironmentVariable(input.env, 'ORCA_CODEX_HOME', platform) !== undefined ||
      readEnvironmentVariable(process.env, 'ORCA_CODEX_HOME', platform) !== undefined
    if (!hasMarker) {
      return { env: input.env, inheritedEnvToDelete: input.inheritedEnvToDelete }
    }
    const nextEnv = { ...input.env }
    deleteEnvName(nextEnv, 'ORCA_CODEX_HOME', platform)
    return {
      env: nextEnv,
      inheritedEnvToDelete: appendEnvDeleteKeys(
        input.inheritedEnvToDelete,
        ['ORCA_CODEX_HOME'],
        platform
      )
    }
  }
  let codexHome: string | null = null
  try {
    codexHome = (await input.prepareSelectedCodexHomeForChat())?.trim() || null
  } catch (error) {
    input.onPreparationError?.(error)
  }
  if (codexHome) {
    const nextEnv = overlayEnvironmentVariables(input.env, { CODEX_HOME: codexHome }, platform)
    deleteEnvName(nextEnv, 'ORCA_CODEX_HOME', platform)
    return {
      env: nextEnv,
      inheritedEnvToDelete: appendEnvDeleteKeys(
        input.inheritedEnvToDelete,
        ['ORCA_CODEX_HOME'],
        platform
      )
    }
  }
  // On System Default or prep failure, strip only a matching PTY-inherited ORCA_CODEX_HOME pair.
  const inheritedMarker =
    readEnvironmentVariable(input.env, 'ORCA_CODEX_HOME', platform) ??
    readEnvironmentVariable(process.env, 'ORCA_CODEX_HOME', platform)
  if (inheritedMarker === undefined) {
    return { env: input.env, inheritedEnvToDelete: input.inheritedEnvToDelete }
  }
  const nextEnv = { ...input.env }
  deleteEnvName(nextEnv, 'ORCA_CODEX_HOME', platform)
  const deleteKeys = ['ORCA_CODEX_HOME']
  const inheritedCodexHome =
    readEnvironmentVariable(nextEnv, 'CODEX_HOME', platform) ??
    readEnvironmentVariable(process.env, 'CODEX_HOME', platform)
  if (inheritedMarker && inheritedCodexHome === inheritedMarker) {
    deleteEnvName(nextEnv, 'CODEX_HOME', platform)
    deleteKeys.push('CODEX_HOME')
  }
  return {
    env: nextEnv,
    inheritedEnvToDelete: appendEnvDeleteKeys(input.inheritedEnvToDelete, deleteKeys, platform)
  }
}
