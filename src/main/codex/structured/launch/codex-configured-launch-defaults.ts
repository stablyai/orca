import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import { isFastServiceTier } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-discovered-model'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'

// Bound config reads so a slow app-server cannot hold the model listing.
const CONFIG_READ_TIMEOUT_MS = 3_000

type CodexConfiguredLaunchDefaults = {
  model: string | null
  effort: string | null
  personality?: string
  serviceTier?: string
  authCredentialStore?: string
  usesLocalModelCatalog?: true
}

function configuredText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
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
    return {
      ...(personality ? { personality } : {}),
      ...(serviceTier ? { serviceTier } : {}),
      ...(authCredentialStore ? { authCredentialStore } : {}),
      ...(modelCatalogJson ? { usesLocalModelCatalog: true as const } : {}),
      model: 'model' in config ? configuredText(config.model) : null,
      effort:
        'model_reasoning_effort' in config ? configuredText(config.model_reasoning_effort) : null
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
  const configuredModel = configured?.model
    ? models.find((model) => model.id === configured.model)
    : undefined
  if (configured?.model && !configuredModel) {
    // Codex runs a configured model the listing omits, so no listed row is what a launch runs.
    return models.map(({ defaultFastMode: _priorFast, ...model }) => ({
      ...model,
      isDefault: false
    }))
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
