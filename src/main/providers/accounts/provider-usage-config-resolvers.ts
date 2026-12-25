import type { Store } from '../../persistence/loading-store/store'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'

/** Wires host-side credential resolvers for API-key and cookie usage providers onto RateLimitService. */
export function registerProviderUsageConfigResolvers(
  rateLimits: RateLimitService,
  store: Store
): void {
  rateLimits.setOpenCodeGoConfigResolver(
    () => {
      const settings = store.getSettings()
      return {
        sessionCookie: settings.opencodeSessionCookie,
        workspaceIdOverride: settings.opencodeWorkspaceId
      }
    },
    async () =>
      (await import('../../opencode/accounts/opencode-go-api-key-store')).readOpenCodeGoApiKey()
  )
  rateLimits.setMiniMaxConfigResolver(async () => {
    const settings = store.getSettings()
    const { readMiniMaxApiKey } = await import('../../minimax/minimax-api-key-store')
    const apiKey = (await readMiniMaxApiKey()) ?? ''
    const sessionCookie = apiKey
      ? ''
      : ((await (await import('../../minimax/minimax-cookie-store')).readMiniMaxSessionCookie()) ??
        '')
    return {
      sessionCookie,
      groupId: settings.minimaxGroupId,
      models: settings.minimaxUsageModels,
      endpoint: settings.minimaxEndpoint,
      apiKey
    }
  })
  rateLimits.setZcodePlanConfigResolver(async () => {
    const { readZcodePlanApiKey } = await import('../../zcode/zcode-plan-api-key-store')
    return {
      site: store.getSettings().zcodePlanSite ?? 'zai',
      apiKey: (await readZcodePlanApiKey()) ?? ''
    }
  })
  rateLimits.setDeepSeekConfigResolver(async () => {
    const { readDeepSeekApiKey } = await import('../../deepseek/deepseek-api-key-store')
    const resolved = await readDeepSeekApiKey()
    return { apiKey: resolved.apiKey ?? '', source: resolved.source }
  })
  rateLimits.setBf16ConfigResolver(async () => {
    const { readBf16ApiKey } = await import('../../bf16/bf16-api-key-store')
    const resolved = await readBf16ApiKey()
    return { apiKey: resolved.apiKey ?? '', source: resolved.source }
  })
}
