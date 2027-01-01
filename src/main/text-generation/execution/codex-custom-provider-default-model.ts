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
import {
  planCommitMessageGeneration,
  type CommitMessagePlanInput
} from '#shared/source-control/ai/generation/commit-message-plan'
import { isPlainRecord } from '#shared/validation/plain-record'
import { getSystemCodexHomePath } from '../../codex/configuration/homes/codex-home-path-resolution'
import { readCodexHomeFile } from '../../codex/structured/launch/codex-configured-launch-defaults'
import { readCodexTopLevelModelProvider } from '../../codex/structured/launch/codex-model-provider-config'
import type { AgentGenerationFailureOutput } from '../failures/agent-failure-output'
import {
  codexSentModel,
  isCodexDefaultModelUnrouted
} from '../failures/codex-unavailable-model-retry'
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
function codexConfigUsesNonOpenAiProvider(config: string, cli: CliProviderOverrides): boolean {
  try {
    const parsed = parseToml(config)
    const activeProfile = cli.profile ?? configuredString(parsed.profile)
    let profileProvider = cli.profileProviders.get(activeProfile ?? '') ?? null
    if (!profileProvider && activeProfile && isPlainRecord(parsed.profiles)) {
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

type CliProviderOverrides = {
  provider: string | null
  profile: string | null
  /** The file in CODEX_HOME that `--profile <name>` layers over `config.toml`. */
  profileFile: string | null
  /** `-c profiles.<name>.model_provider=...`, by profile name. */
  profileProviders: Map<string, string>
  localProvider: boolean
}

function readCliProviderOverrides(args: readonly GenerationArgument[]): CliProviderOverrides {
  const tokens = generationOptionTokens(args)
  let provider: string | null = null
  let profile: string | null = null
  const profileProviders = new Map<string, string>()
  let profileFile: string | null = null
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
    const profileKey = /^profiles\.(.+)\.model_provider$/.exec(match?.[1] ?? '')
    const profileProvider = unquoteTomlScalar(match?.[2] ?? '')
    if (profileKey && profileProvider) {
      profileProviders.set(profileKey[1], profileProvider)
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
      profileFile = /^[\w-]+$/.test(value) ? `${value}.config.toml` : null
    }
    profileFlag = findOptionOccurrence(
      tokens,
      ['-p', '--profile'],
      true,
      CODEX_VALUE_OPTIONS,
      profileFlag.index + profileFlag.consumed
    )
  }
  // `--local-provider` alone changes nothing; only `--oss` turns the local provider on.
  const localProvider = findOptionOccurrence(tokens, ['--oss'], false, CODEX_VALUE_OPTIONS) !== null
  return { provider, profile, profileFile, profileProviders, localProvider }
}

/**
 * Whether a Codex text-generation run targets a non-OpenAI `model_provider`, so Orca's hardcoded
 * OpenAI fallback model should be omitted in favor of Codex's configured default.
 */
async function codexUsesNonOpenAiProvider(input: {
  args: readonly GenerationArgument[]
  planEnv?: Record<string, string>
  target: CommitMessageGenerationTarget
  platform?: NodeJS.Platform
}): Promise<boolean> {
  const cli = readCliProviderOverrides(input.args)
  if (cli.localProvider) {
    return true
  }
  if (cli.provider !== null) {
    return cli.provider !== 'openai'
  }
  const cliProfileProvider = cli.profileProviders.get(cli.profile ?? '')
  if (cliProfileProvider) {
    return cliProfileProvider !== 'openai'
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
    if (cli.profileFile) {
      const provider = readCodexTopLevelModelProvider(
        await readCodexHomeFile(codexHome, cli.profileFile)
      )
      if (provider !== null) {
        return provider !== 'openai'
      }
    }
    const config = await readCodexHomeFile(codexHome, 'config.toml')
    return codexConfigUsesNonOpenAiProvider(config, cli)
  } catch {
    return false
  }
}

type GenerationPlan = Extract<ReturnType<typeof planCommitMessageGeneration>, { ok: true }>

/** Lets Codex run its own configured model where Orca's default may not exist; a model the user or a recipe picked stays. */
export function planCodexDefaultModel(input: {
  params: CommitMessagePlanInput & { usesOrcaDefaultModel?: boolean }
  prompt: string
  planned: GenerationPlan
  target: CommitMessageGenerationTarget
}): {
  firstPlan: GenerationPlan | Promise<GenerationPlan>
  planAfterUnroutedModel: (
    ran: GenerationPlan,
    failure: AgentGenerationFailureOutput | undefined
  ) => GenerationPlan | null
} {
  const { params, prompt, planned, target } = input
  const unchanged = { firstPlan: planned, planAfterUnroutedModel: () => null }
  if (params.agentId !== 'codex' || !params.usesOrcaDefaultModel) {
    return unchanged
  }
  const sentModel = codexSentModel(planned.localArgs)
  const ownModelPlan = planCommitMessageGeneration({ ...params, omitDefaultModel: true }, prompt)
  // The same model without Orca's default means a recipe names it.
  if (!sentModel || !ownModelPlan.ok || codexSentModel(ownModelPlan.localArgs) === sentModel) {
    return unchanged
  }
  return {
    firstPlan: codexUsesNonOpenAiProvider({
      args: planned.localArgs,
      planEnv: planned.plan.env,
      target
    }).then((usesOwnModel) => (usesOwnModel ? ownModelPlan : planned)),
    planAfterUnroutedModel: (ran, failure) =>
      ran === planned && isCodexDefaultModelUnrouted(sentModel, failure) ? ownModelPlan : null
  }
}
