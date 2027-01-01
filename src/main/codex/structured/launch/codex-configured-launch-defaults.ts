import { parseEnv } from 'node:util'
import { join } from 'node:path'
import { parse as parseToml } from 'smol-toml'
import { readEnvironmentVariable } from '../../../../shared/shell/launch/environment-overlay'
import { readNodeFileWithinLimit } from '../../../../shared/file-content/node-bounded-file-reader'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { MAX_AGENT_STATE_FILE_BYTES } from '../../configuration/agent-state-file-reader'
import { getSystemCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { isCodexSubscriptionAuth } from '../../../codex-accounts/credentials/codex-account-identity'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { labelFromModelId } from '#shared/agent-session/options/model-catalog/model-id-label'
import { isFastServiceTier } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'

// Bound config reads so a slow app-server cannot hold the model listing.
const CONFIG_READ_TIMEOUT_MS = 3_000

type CodexConfiguredLaunchDefaults = {
  model: string | null
  effort: string | null
  personality?: string
  serviceTier?: string
  hostCredentials?: boolean
  authCredentialStore?: string
  usesLocalModelCatalog?: true
  modelProviders?: ReadonlyMap<string, string>
  /** The provider Codex starts on, when config names one other than OpenAI. */
  ownProvider?: string
  /** That provider names its own key, which Codex sends whether or not an OpenAI account is signed in. */
  ownProviderKey?: true
}

const workloadMarkers = [
  'OPENAI_FEDERATION_RULE_ID',
  'OPENAI_IDENTITY_TOKEN_FILE',
  'OPENAI_IDENTITY_TOKEN_SOURCE',
  'OPENAI_SPIFFE_AUDIENCE',
  'OPENAI_SPIFFE_ID'
]

export function codexEnvironmentOverridesLogin(env: NodeJS.ProcessEnv): boolean {
  return (
    Boolean(readEnvironmentVariable(env, 'CODEX_ACCESS_TOKEN')?.trim()) ||
    workloadMarkers.some((key) => readEnvironmentVariable(env, key) !== undefined)
  )
}

function hostProvider(provider: unknown, store: unknown): boolean {
  return (provider == null || provider === 'openai') && store === 'file'
}

export async function readCodexHomeFile(home: string, name: string): Promise<string> {
  try {
    const file = await readNodeFileWithinLimit(join(home, name), MAX_AGENT_STATE_FILE_BYTES, {
      regularFileOnly: true
    })
    return file.buffer.toString('utf8')
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return ''
    }
    throw error
  }
}

// Both homes can supply settings during two-way sync. Only the launch home supplies .env.
export async function codexUsesHostCredentials(
  home: string,
  env: NodeJS.ProcessEnv
): Promise<boolean> {
  try {
    if (
      codexEnvironmentOverridesLogin(env) ||
      codexEnvironmentOverridesLogin(parseEnv(await readCodexHomeFile(home, '.env')))
    ) {
      return false
    }
    for (const path of new Set([home, getSystemCodexHomePath()])) {
      const config = parseToml(await readCodexHomeFile(path, 'config.toml'))
      if (!hostProvider(config.model_provider, config.cli_auth_credentials_store ?? 'file')) {
        return false
      }
    }
    const login = await readCodexHomeFile(home, 'auth.json')
    return !login || isCodexSubscriptionAuth(JSON.parse(login))
  } catch {
    return false
  }
}

function configuredText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function configuredModelProviders(providers: unknown): Map<string, string> {
  const names = new Map<string, string>()
  if (typeof providers === 'object' && providers !== null && !Array.isArray(providers)) {
    for (const [id, provider] of Object.entries(providers)) {
      if (
        id !== 'openai' &&
        typeof provider === 'object' &&
        provider !== null &&
        'name' in provider
      ) {
        const name = configuredText(provider.name)
        if (name) {
          names.set(id, name)
        }
      }
    }
  }
  return names
}

function providerNamesItsKey(providers: unknown, id: string): boolean {
  const provider: unknown =
    typeof providers === 'object' && providers !== null ? Reflect.get(providers, id) : null
  return (
    typeof provider === 'object' &&
    provider !== null &&
    (('env_key' in provider && configuredText(provider.env_key) !== null) ||
      ('experimental_bearer_token' in provider &&
        configuredText(provider.experimental_bearer_token) !== null))
  )
}

export async function readCodexConfiguredLaunchDefaults(
  connection: Pick<CodexAppServerConnection, 'request'>,
  timeoutMs: number | null = CONFIG_READ_TIMEOUT_MS,
  cwd?: string
): Promise<CodexConfiguredLaunchDefaults | null> {
  try {
    const response = await connection.request('config/read', cwd ? { cwd } : {}, {
      timeoutMs: timeoutMs === null ? null : Math.min(timeoutMs, CONFIG_READ_TIMEOUT_MS)
    })
    const config =
      typeof response === 'object' && response !== null && 'config' in response
        ? response.config
        : null
    if (typeof config !== 'object' || config === null || Array.isArray(config)) {
      return null
    }
    if (
      Object.entries(config).some(
        ([key, value]) =>
          ['model', 'model_reasoning_effort', 'personality', 'service_tier'].includes(key) &&
          value != null &&
          typeof value !== 'string'
      )
    ) {
      return null
    }
    const personality = 'personality' in config ? configuredText(config.personality) : null
    const serviceTier = 'service_tier' in config ? configuredText(config.service_tier) : null
    const authCredentialStore =
      'cli_auth_credentials_store' in config
        ? configuredText(config.cli_auth_credentials_store)
        : null
    const modelCatalogJson =
      'model_catalog_json' in config ? configuredText(config.model_catalog_json) : null
    const ownProvider = 'model_provider' in config ? configuredText(config.model_provider) : null
    return {
      hostCredentials:
        'model_provider' in config &&
        'cli_auth_credentials_store' in config &&
        hostProvider(config.model_provider, config.cli_auth_credentials_store ?? 'file'),
      ...(personality ? { personality } : {}),
      ...(serviceTier ? { serviceTier } : {}),
      ...(authCredentialStore ? { authCredentialStore } : {}),
      ...(modelCatalogJson ? { usesLocalModelCatalog: true as const } : {}),
      model: 'model' in config ? configuredText(config.model) : null,
      effort:
        'model_reasoning_effort' in config ? configuredText(config.model_reasoning_effort) : null,
      ...(ownProvider && ownProvider !== 'openai' ? { ownProvider } : {}),
      ...(ownProvider &&
      'model_providers' in config &&
      providerNamesItsKey(config.model_providers, ownProvider)
        ? { ownProviderKey: true as const }
        : {}),
      ...('model_providers' in config
        ? { modelProviders: configuredModelProviders(config.model_providers) }
        : {})
    }
  } catch {
    // Refusal and transport failure leave configuration unknown.
    return null
  }
}

/** Launches follow configured model/effort; model/list marks only Codex's recommendation. */
export function applyCodexConfiguredLaunchDefaults(
  models: AgentSessionModelOption[],
  configured: CodexConfiguredLaunchDefaults | null
): AgentSessionModelOption[] {
  const configuredId = configured?.model
  const configuredModel = configuredId
    ? models.find((model) => model.id === configuredId)
    : undefined
  if (configuredId && !configuredModel) {
    // Codex runs a configured model the listing omits, so no listed row is what a launch runs.
    const listed = models.map(({ defaultFastMode: _priorFast, ...model }) => ({
      ...model,
      isDefault: false
    }))
    if (!configured?.ownProvider) {
      return listed
    }
    // Codex never lists another provider's models, so config is the only proof of this one.
    return [
      ...listed,
      {
        id: configuredId,
        label: labelFromModelId(configuredId),
        isDefault: true,
        efforts: [],
        declaredDefaultEffort: null,
        effortsKnown: false
      }
    ]
  }
  const defaultModel = configuredModel ?? models.find((model) => model.isDefault)
  const effort = configured?.effort ?? null
  const defaultEffort =
    effort && defaultModel?.efforts.some((choice) => choice.value === effort) ? effort : null
  const configuredTier = configured?.serviceTier ?? null
  const defaultFast =
    configuredTier !== null &&
    (defaultModel?.serviceTiers?.some(
      (tier) =>
        isFastServiceTier(tier) &&
        (tier.value === configuredTier ||
          configuredTier === 'priority' ||
          configuredTier === 'fast')
    ) === true ||
      ((configuredTier === 'priority' || configuredTier === 'fast') &&
        defaultModel?.supportsFastMode === true))
  const clearFast =
    configured !== null && !defaultFast && models.some((model) => model.defaultFastMode)
  if (!configuredModel && !defaultEffort && !defaultFast && !clearFast) {
    return effort && defaultModel
      ? models.map((model) =>
          model === defaultModel ? { ...model, declaredDefaultEffort: null } : model
        )
      : models
  }
  return models.map((model) => {
    const isDefault = model === defaultModel
    const { defaultFastMode: _priorFast, ...base } = model
    const fast = isDefault && defaultFast ? { defaultFastMode: true as const } : {}
    return isDefault && defaultEffort
      ? { ...base, isDefault, defaultEffort, declaredDefaultEffort: defaultEffort, ...fast }
      : {
          ...base,
          isDefault,
          ...(isDefault && effort ? { declaredDefaultEffort: null } : {}),
          ...fast
        }
  })
}
