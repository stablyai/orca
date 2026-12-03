import { createHash } from 'node:crypto'
import { parse as parseToml } from 'smol-toml'
import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'

const DEFAULT_OAUTH_HOST = 'https://auth.kimi.com'
const DEFAULT_BASE_URL = 'https://api.kimi.com/coding/v1'

export type KimiCodeRuntimeAuth = {
  /** File stem under `<kimi home>/credentials/`. */
  tokenName: string
  usageUrl: string
}

const KimiManagedProviderSchema = lazyZodSchema(() =>
  z.object({
    base_url: z.string().optional(),
    oauth: z.object({ oauth_host: z.string().optional() }).optional()
  })
)

type KimiManagedProviderConfig = z.infer<typeof KimiManagedProviderSchema>

const KimiConfigSchema = lazyZodSchema(() =>
  z.object({
    providers: z.object({ 'managed:kimi-code': KimiManagedProviderSchema.optional() }).optional()
  })
)

function readManagedProviderConfig(configToml: string): KimiManagedProviderConfig | undefined {
  try {
    const parsed = KimiConfigSchema.safeParse(parseToml(configToml))
    return parsed.success ? parsed.data.providers?.['managed:kimi-code'] : undefined
  } catch {
    return undefined
  }
}

const KimiModelBillingSchema = lazyZodSchema(() =>
  z.object({
    default_model: z.string().optional(),
    models: z.record(
      z.string(),
      z.object({ provider: z.string(), base_url: z.string().optional() })
    ),
    providers: z.object({
      'managed:kimi-code': z.object({
        type: z.literal('kimi'),
        oauth: z.object({}),
        api_key: z.string().optional(),
        api_key_env: z.string().optional(),
        env: z.record(z.string(), z.string()).optional()
      })
    })
  })
)

export function kimiUsesSubscription(
  configToml: string,
  model: string | undefined,
  environment: NodeJS.ProcessEnv,
  usageUrl: string
): boolean {
  if (!model && environment.KIMI_MODEL_NAME?.trim()) {
    return false
  }
  const parsed = KimiModelBillingSchema.safeParse(parseToml(configToml))
  if (!parsed.success) {
    return false
  }
  const selected = model?.replace(/,thinking$/, '') ?? parsed.data.default_model
  const alias = selected ? parsed.data.models[selected] : undefined
  const provider = parsed.data.providers['managed:kimi-code']
  return (
    alias?.provider === 'managed:kimi-code' &&
    (!alias.base_url || `${stripTrailingSlashes(alias.base_url)}/usages` === usageUrl) &&
    !provider.api_key?.trim() &&
    !provider.api_key_env?.trim() &&
    !provider.env?.KIMI_API_KEY?.trim()
  )
}

function stripTrailingSlashes(value: string): string {
  return value.replace(/\/+$/, '')
}

/** Match Kimi Code 2.x (@moonshot-ai/kimi-code dist/main.mjs): effective OAuth host/base URL, not stale oauth.key, select the token. */
export function resolveKimiCodeRuntimeAuth(
  configToml: string,
  env: NodeJS.ProcessEnv = process.env
): KimiCodeRuntimeAuth {
  const provider = readManagedProviderConfig(configToml)
  const envBaseUrl = env.KIMI_CODE_BASE_URL
  const envOAuthHost = env.KIMI_CODE_OAUTH_HOST ?? env.KIMI_OAUTH_HOST
  const hasEnvOverride = envBaseUrl !== undefined || envOAuthHost !== undefined
  const baseUrl = envBaseUrl !== undefined ? stripTrailingSlashes(envBaseUrl) : provider?.base_url
  const oauthHost = hasEnvOverride ? envOAuthHost : provider?.oauth?.oauth_host

  const effectiveHost = stripTrailingSlashes((oauthHost ?? DEFAULT_OAUTH_HOST).trim())
  const effectiveBaseUrl = stripTrailingSlashes(baseUrl ?? DEFAULT_BASE_URL)
  const isShared = effectiveHost === DEFAULT_OAUTH_HOST && effectiveBaseUrl === DEFAULT_BASE_URL
  // Key order matters: the CLI hashes JSON.stringify({ oauthHost, baseUrl }).
  const scope = JSON.stringify({ oauthHost: effectiveHost, baseUrl: effectiveBaseUrl })
  return {
    tokenName: isShared
      ? 'kimi-code'
      : `kimi-code-env-${createHash('sha256').update(scope).digest('hex').slice(0, 16)}`,
    usageUrl: `${effectiveBaseUrl}/usages`
  }
}
