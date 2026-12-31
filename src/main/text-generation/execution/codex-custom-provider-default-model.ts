import { join, resolve } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { findOptionOccurrence } from '#shared/cli/command-option-occurrence'
import { wslDistroForCommand } from '#shared/file-access/wsl-paths'
import { mergeCommandEnvironment } from '#shared/shell/launch/command-environment'
import { readEnvironmentVariable } from '#shared/shell/launch/environment-overlay'
import {
  generationOptionTokens,
  type GenerationArgument
} from '#shared/source-control/ai/generation/generation-argument'
import { isPlainRecord } from '#shared/validation/plain-record'
import { getSystemCodexHomePath } from '../../codex/configuration/homes/codex-home-path-resolution'
import { readCodexHomeFile } from '../../codex/structured/launch/codex-configured-launch-defaults'
import { readCodexTopLevelModelProvider } from '../../codex/structured/launch/codex-model-provider-config'
import type { CommitMessageGenerationTarget } from '../source-control-text-generation-types'

const CODEX_VALUE_OPTIONS = [
  '--model',
  '-m',
  '-c',
  '--config',
  '-p',
  '--profile',
  '--profile-v2',
  '-s',
  '--sandbox',
  '-C',
  '--cd',
  '--enable',
  '--disable',
  '--local-provider'
] as const

function unquoteTomlScalar(raw: string): string {
  const trimmed = raw.trim()
  return trimmed.replace(/^(["'])(.*)\1$/, '$2').trim()
}

function configuredString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

/** Whether a Codex `config.toml` resolves to a non-OpenAI `model_provider` (top-level or active profile). */
function codexConfigUsesNonOpenAiProvider(config: string, cliProfile?: string | null): boolean {
  if (!config.trim()) {
    return false
  }
  try {
    const parsed = parseToml(config)
    const activeProfile = cliProfile?.trim() || configuredString(parsed.profile)
    let profileProvider: string | null = null
    if (activeProfile && isPlainRecord(parsed.profiles)) {
      const table = parsed.profiles[activeProfile]
      if (isPlainRecord(table)) {
        profileProvider = configuredString(table.model_provider)
      }
    }
    const provider = profileProvider ?? configuredString(parsed.model_provider)
    return provider !== null && provider !== 'openai'
  } catch {
    const provider = readCodexTopLevelModelProvider(config)
    return provider !== null && provider !== 'openai'
  }
}

function readCliProviderOverrides(args: readonly GenerationArgument[]): {
  provider: string | null
  profile: string | null
  localProvider: boolean
} {
  const tokens = generationOptionTokens(args)
  let provider: string | null = null
  let profile: string | null = null
  let localProvider = false
  let found = findOptionOccurrence(tokens, ['-c', '--config'], true, CODEX_VALUE_OPTIONS)
  while (found) {
    const value = found.value ?? ''
    const match = /^\s*([\w.-]+)\s*=(.*)$/.exec(value)
    if (match?.[1] === 'model_provider') {
      const parsed = unquoteTomlScalar(match[2])
      if (parsed) {
        provider = parsed
      }
    } else if (match?.[1] === 'profile') {
      const parsed = unquoteTomlScalar(match[2])
      if (parsed) {
        profile = parsed
      }
    }
    found = findOptionOccurrence(
      tokens,
      ['-c', '--config'],
      true,
      CODEX_VALUE_OPTIONS,
      found.index + found.consumed
    )
  }
  let profileFlag = findOptionOccurrence(tokens, ['-p', '--profile'], true, CODEX_VALUE_OPTIONS)
  while (profileFlag) {
    const value = profileFlag.value?.trim()
    if (value) {
      profile = value
    }
    profileFlag = findOptionOccurrence(
      tokens,
      ['-p', '--profile'],
      true,
      CODEX_VALUE_OPTIONS,
      profileFlag.index + profileFlag.consumed
    )
  }
  if (
    findOptionOccurrence(tokens, ['--oss'], false, CODEX_VALUE_OPTIONS) !== null ||
    findOptionOccurrence(tokens, ['--local-provider'], true, CODEX_VALUE_OPTIONS) !== null
  ) {
    localProvider = true
  }
  return { provider, profile, localProvider }
}

/**
 * Whether a Codex text-generation run targets a non-OpenAI `model_provider`, so Orca's hardcoded
 * OpenAI fallback model should be omitted in favor of Codex's configured default.
 */
export async function codexUsesNonOpenAiProvider(input: {
  args: readonly GenerationArgument[]
  planEnv?: Record<string, string>
  target: CommitMessageGenerationTarget
  platform?: NodeJS.Platform
}): Promise<boolean> {
  const cli = readCliProviderOverrides(input.args)
  if (cli.provider !== null) {
    return cli.provider !== 'openai'
  }
  if (cli.localProvider) {
    return true
  }
  if (input.target.kind !== 'local') {
    return false
  }
  const platform = input.platform ?? process.platform
  // WSL runs Codex inside Linux; never inspect the Windows host's config.toml for a WSL target.
  if (wslDistroForCommand(input.target.cwd, input.target.wslDistro)) {
    return false
  }
  const spawnEnv = mergeCommandEnvironment(input.target.env, input.planEnv, platform)
  // Explicit child envs can strip CODEX_HOME; do not restore it from the host environment.
  const rawHome =
    spawnEnv === undefined
      ? readEnvironmentVariable(process.env, 'CODEX_HOME', platform)
      : readEnvironmentVariable(spawnEnv, 'CODEX_HOME', platform)
  const envUserHome =
    spawnEnv === undefined
      ? undefined
      : readEnvironmentVariable(spawnEnv, platform === 'win32' ? 'USERPROFILE' : 'HOME', platform)
  const codexHome = rawHome?.trim()
    ? resolve(input.target.cwd, rawHome.trim())
    : envUserHome?.trim()
      ? join(envUserHome.trim(), '.codex')
      : getSystemCodexHomePath()
  try {
    const config = await readCodexHomeFile(codexHome, 'config.toml')
    return codexConfigUsesNonOpenAiProvider(config, cli.profile)
  } catch {
    return false
  }
}
