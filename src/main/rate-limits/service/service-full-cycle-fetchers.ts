import { createHash } from 'node:crypto'
import type {
  ProviderRateLimits,
  UsageReadingAccount
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import type { GrokAuthReadResult } from '../providers/grok/grok-auth'
import type { OpenCodeGoApiKeyResolution } from '../providers/opencode-go/opencode-go-api-key-source'
import { providerDisabledUsageSnapshot } from './disabled-usage-snapshot'
import {
  settleSiblingProviderFetch,
  type SettledProviderResult
} from './service-sibling-provider-result'
import type {
  GatedUsageProvider,
  InternalRateLimitState,
  MiniMaxResolvedConfig,
  OpenCodeGoResolvedConfig,
  ZcodePlanResolvedConfig
} from './service-types'

export const EMPTY_OPENCODE_GO_CONFIG: OpenCodeGoResolvedConfig = {
  sessionCookie: '',
  workspaceIdOverride: '',
  apiKey: '',
  apiKeyError: null,
  apiKeyReadSkipped: false
}

export const EMPTY_MINIMAX_CONFIG_RESULT: MiniMaxResolvedConfig = {
  config: {
    sessionCookie: '',
    groupId: '',
    models: 'general',
    endpoint: 'overseas',
    apiKey: ''
  },
  error: null
}

export const EMPTY_ZCODE_PLAN_CONFIG_RESULT: ZcodePlanResolvedConfig = {
  config: { site: 'zai', apiKey: '' },
  error: null
}

/** Hash credentials so config changes discard stale readings without retaining raw keys. */
export function hashOpenCodeGoConfig(config: OpenCodeGoResolvedConfig): string {
  const apiKeyFingerprint = config.apiKey
    ? createHash('sha256').update(config.apiKey).digest('hex')
    : ''
  return `${config.sessionCookie}|${config.workspaceIdOverride}|${apiKeyFingerprint}|${config.apiKeyError ?? ''}`
}

export function hashMiniMaxConfig(result: MiniMaxResolvedConfig): string {
  const { sessionCookie, groupId, models, endpoint, apiKey } = result.config
  return `${sessionCookie}|${groupId}|${models}|${endpoint}|${apiKey}|${result.error ?? ''}`
}

export function hashZcodePlanConfig(result: ZcodePlanResolvedConfig): string {
  const { site, apiKey } = result.config
  return apiKey
    ? `${site}|${createHash('sha256').update(apiKey).digest('hex')}`
    : (result.error ?? '')
}

function makeMiniMaxCredentialError(message: string): ProviderRateLimits {
  return {
    provider: 'minimax',
    session: null,
    weekly: null,
    updatedAt: Date.now(),
    error: message,
    status: 'error',
    usageMetadata: { failureKind: 'keychain-unavailable', source: 'web' }
  }
}

function makeZcodePlanCredentialError(message: string): ProviderRateLimits {
  return {
    provider: 'zcode',
    session: null,
    weekly: null,
    monthly: null,
    updatedAt: Date.now(),
    error: message,
    status: 'error',
    usageMetadata: { failureKind: 'keychain-unavailable', source: 'web' }
  }
}

export type StartFullCycleProviderFetchesArgs = {
  force?: boolean
  previousState: InternalRateLimitState
  cycleSignal: AbortSignal
  providerSignals: Record<GatedUsageProvider, AbortSignal>
  claudeFetchSignal: AbortSignal
  networkProxySettings: NetworkProxySettings | undefined
  claudeDisabled: boolean
  claudeFetchGated: boolean
  claudeAuthPreparation: ClaudeRuntimeAuthPreparation | undefined
  allowClaudePtyFallback: boolean
  allowClaudeUsagePanelSupplement: boolean
  codexDisabled: boolean
  codexFetchGated: boolean
  codexHomePath: string | null
  codexReadingAccount: UsageReadingAccount | undefined
  missingWslCodexHome: ProviderRateLimits | null
  opencodeSkipped: boolean
  openCodeGoApiKey: string
  openCodeGoCookie: string
  openCodeGoWorkspaceIdOverride: string
  onOpenCodeGoApiKeyResolved: (resolution: OpenCodeGoApiKeyResolution) => void
  kimiDisabled: boolean
  fetchKimi: (signal: AbortSignal) => Promise<ProviderRateLimits>
  miniMaxDisabled: boolean
  miniMaxConfigResult: MiniMaxResolvedConfig
  grokDisabled: boolean
  grokAuthReadResult: GrokAuthReadResult | null
  geminiDisabled: boolean
  kiroDisabled: boolean
  geminiCliOAuthEnabled: boolean
  cursorDisabled: boolean
  onCursorAuthConfigured: (configured: boolean) => void
  zcodeSkipped: boolean
  zcodePlanConfigResult: ZcodePlanResolvedConfig
  zcodePlanCredential: { apiKey: string; baseUrl: string } | null
}

export type StartedFullCycleProviderFetches = {
  resultsPromise: Promise<
    [
      PromiseSettledResult<ProviderRateLimits>,
      PromiseSettledResult<ProviderRateLimits>,
      PromiseSettledResult<ProviderRateLimits>,
      PromiseSettledResult<ProviderRateLimits>,
      PromiseSettledResult<ProviderRateLimits>
    ]
  >
  grokResultPromise: Promise<SettledProviderResult>
  geminiResultPromise: Promise<SettledProviderResult>
  kiroResultPromise: Promise<SettledProviderResult>
  cursorResultPromise: Promise<SettledProviderResult>
  zcodeResultPromise: Promise<SettledProviderResult>
}

/** Starts all sibling provider fetches for a full cycle while respecting disabled and gated slots. */
export function startFullCycleProviderFetches(
  args: StartFullCycleProviderFetchesArgs
): StartedFullCycleProviderFetches {
  const { previousState, cycleSignal, providerSignals } = args
  // Bind each provider's pre-captured cycle signal before dynamic imports so mid-import disables abort.
  const boundSignal = (provider: GatedUsageProvider): AbortSignal =>
    AbortSignal.any([cycleSignal, providerSignals[provider]])
  const cursorSignal = boundSignal('cursor')
  const zcodeSignal = boundSignal('zcode')
  const grokSignal = boundSignal('grok')
  const geminiSignal = boundSignal('gemini')
  const kiroSignal = boundSignal('kiro')
  const codexSignal = boundSignal('codex')
  const opencodeSignal = boundSignal('opencode-go')
  const kimiSignal = boundSignal('kimi')
  const miniMaxSignal = boundSignal('minimax')

  // Async Keychain/worker DB reads must not delay other providers.
  const cursorResultPromise = settleSiblingProviderFetch(
    args.cursorDisabled
      ? Promise.resolve(providerDisabledUsageSnapshot('cursor'))
      : Promise.all([
          import('../providers/cursor/cursor-auth'),
          import('../providers/cursor/cursor-fetcher')
        ]).then(async ([{ readCursorAuthSession }, { fetchCursorRateLimits }]) => {
          const retryLinuxKeyringError = args.force === true
          const authReadResult = cursorSignal.aborted
            ? null
            : await readCursorAuthSession({ retryLinuxKeyringError })
          if (!authReadResult || cursorSignal.aborted) {
            return providerDisabledUsageSnapshot('cursor')
          }
          args.onCursorAuthConfigured(authReadResult.status === 'ok')
          return fetchCursorRateLimits({
            signal: cursorSignal,
            authReadResult,
            networkProxySettings: args.networkProxySettings,
            retryLinuxKeyringError
          })
        })
  )

  const zcodeResultPromise = settleSiblingProviderFetch(
    args.zcodeSkipped
      ? Promise.resolve(providerDisabledUsageSnapshot('zcode'))
      : args.zcodePlanConfigResult.error
        ? Promise.resolve(makeZcodePlanCredentialError(args.zcodePlanConfigResult.error))
        : import('../providers/zcode/zcode-usage-fetcher').then(({ fetchZcodeRateLimits }) =>
            zcodeSignal.aborted
              ? providerDisabledUsageSnapshot('zcode')
              : fetchZcodeRateLimits({
                  signal: zcodeSignal,
                  planCredential: args.zcodePlanCredential
                })
          )
  )

  const grokResultPromise = settleSiblingProviderFetch(
    args.grokDisabled
      ? Promise.resolve(providerDisabledUsageSnapshot('grok'))
      : import('../providers/grok/grok-fetcher').then(({ fetchGrokRateLimits }) =>
          grokSignal.aborted
            ? providerDisabledUsageSnapshot('grok')
            : fetchGrokRateLimits({
                signal: grokSignal,
                authReadResult: args.grokAuthReadResult ?? undefined
              })
        )
  )

  const kiroResultPromise = settleSiblingProviderFetch(
    args.kiroDisabled
      ? Promise.resolve(providerDisabledUsageSnapshot('kiro'))
      : import('../providers/kiro/kiro-usage-fetcher').then(({ fetchKiroRateLimits }) =>
          kiroSignal.aborted
            ? providerDisabledUsageSnapshot('kiro')
            : fetchKiroRateLimits({ signal: kiroSignal })
        )
  )

  const geminiResultPromise = settleSiblingProviderFetch(
    args.geminiDisabled
      ? Promise.resolve(providerDisabledUsageSnapshot('gemini'))
      : import('../providers/gemini/gemini-usage-fetcher').then(({ fetchGeminiRateLimits }) =>
          geminiSignal.aborted
            ? providerDisabledUsageSnapshot('gemini')
            : fetchGeminiRateLimits(args.geminiCliOAuthEnabled, geminiSignal)
        )
  )

  const resultsPromise = Promise.allSettled([
    args.claudeFetchGated
      ? Promise.resolve(
          args.claudeDisabled
            ? providerDisabledUsageSnapshot('claude')
            : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: gated slot preserves prior reading without applying it.
              (previousState.claude as ProviderRateLimits)
        )
      : import('../providers/claude/claude-active-usage-fetch').then(
          ({ fetchActiveClaudeRateLimits }) =>
            args.claudeFetchSignal.aborted
              ? providerDisabledUsageSnapshot('claude')
              : fetchActiveClaudeRateLimits({
                  authPreparation: args.claudeAuthPreparation,
                  allowPtyFallback: args.allowClaudePtyFallback,
                  allowUsagePanelSupplement: args.allowClaudeUsagePanelSupplement,
                  networkProxySettings: args.networkProxySettings,
                  signal: args.claudeFetchSignal
                })
        ),
    args.codexFetchGated
      ? Promise.resolve(
          args.codexDisabled
            ? providerDisabledUsageSnapshot('codex')
            : // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: gated slot preserves prior reading without applying it.
              (previousState.codex as ProviderRateLimits)
        )
      : (args.missingWslCodexHome ??
        import('../providers/codex/codex-fetcher').then(({ fetchCodexRateLimits }) =>
          codexSignal.aborted
            ? providerDisabledUsageSnapshot('codex')
            : fetchCodexRateLimits({
                codexHomePath: args.codexHomePath,
                readingAccount: args.codexReadingAccount,
                networkProxySettings: args.networkProxySettings,
                signal: codexSignal
              })
        )),
    args.opencodeSkipped
      ? Promise.resolve(providerDisabledUsageSnapshot('opencode-go'))
      : import('../providers/opencode-go/opencode-go-usage-source-selection').then(
          ({ fetchOpenCodeGoUsage }) =>
            opencodeSignal.aborted
              ? providerDisabledUsageSnapshot('opencode-go')
              : fetchOpenCodeGoUsage({
                  settingsApiKey: args.openCodeGoApiKey,
                  onApiKeyResolved: args.onOpenCodeGoApiKeyResolved,
                  cookie: args.openCodeGoCookie,
                  force: args.force,
                  workspaceIdOverride: args.openCodeGoWorkspaceIdOverride || undefined,
                  networkProxySettings: args.networkProxySettings,
                  signal: opencodeSignal
                })
        ),
    args.kimiDisabled
      ? Promise.resolve(providerDisabledUsageSnapshot('kimi'))
      : args.fetchKimi(kimiSignal),
    args.miniMaxDisabled
      ? Promise.resolve(providerDisabledUsageSnapshot('minimax'))
      : args.miniMaxConfigResult.error
        ? Promise.resolve(makeMiniMaxCredentialError(args.miniMaxConfigResult.error))
        : import('../providers/minimax/minimax-fetcher').then(({ fetchMiniMaxRateLimits }) =>
            miniMaxSignal.aborted
              ? providerDisabledUsageSnapshot('minimax')
              : fetchMiniMaxRateLimits({
                  cookie: args.miniMaxConfigResult.config.sessionCookie,
                  groupId: args.miniMaxConfigResult.config.groupId,
                  models: args.miniMaxConfigResult.config.models,
                  endpointMode: args.miniMaxConfigResult.config.endpoint,
                  apiKey: args.miniMaxConfigResult.config.apiKey,
                  signal: miniMaxSignal
                })
          )
  ])

  return {
    resultsPromise,
    grokResultPromise,
    geminiResultPromise,
    kiroResultPromise,
    cursorResultPromise,
    zcodeResultPromise
  }
}
