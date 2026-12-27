import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  ProviderRateLimits,
  RateLimitState
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { DEFAULT_STATUS_BAR_ITEMS } from '#shared/status-bar/status-bar-defaults'
import type { StatusBarItem } from '#shared/ui-chrome/ui-chrome-types'
import {
  LOCAL_NATIVE_HOST_SCOPE_KEY,
  localAgentInventoryContextKey
} from '@/runtime/hosts/preflight/local-preflight-context-key'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '../../../store/index'
import type { AppState } from '../../../store/types'
import { StatusBar } from '../../status-bar/StatusBar'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { AppearanceStatusBarSetting } from './AppearanceStatusBarSetting'
import {
  USAGE_STATUS_BAR_PROVIDER_AGENTS,
  type UsageStatusBarProvider
} from './AppearanceStatusBarToggles'

const NOW = Date.now()
const ALL_AGENTS_KEY = localAgentInventoryContextKey(undefined, true)
const HOUR = 3_600_000
const DAY = 24 * HOUR
const CHROME: StatusBarItem[] = ['ssh', 'resource-usage', 'ports', 'git-blame']
const win = (usedPercent: number, windowMinutes: number, resetsInMs: number) => ({
  usedPercent,
  windowMinutes,
  resetsAt: NOW + resetsInMs,
  resetDescription: null
})
const reading = (
  provider: UsageStatusBarProvider,
  windows: Partial<ProviderRateLimits> = {}
): ProviderRateLimits => ({
  provider,
  session: null,
  weekly: null,
  updatedAt: NOW - 30_000,
  error: null,
  status: 'ok',
  ...windows
})

const unavailable = (provider: UsageStatusBarProvider) =>
  reading(provider, { status: 'unavailable' })
const NO_USAGE = createEmptyRateLimitState({
  claude: unavailable('claude'),
  codex: unavailable('codex'),
  kimi: unavailable('kimi'),
  muse: unavailable('muse')
})
const MIXED_LIMITS: RateLimitState = {
  ...NO_USAGE,
  claude: reading('claude', { session: win(42, 300, 2 * HOUR), weekly: win(28, 10_080, 4 * DAY) }),
  codex: reading('codex', { session: win(18, 300, 3 * HOUR), weekly: win(64, 10_080, 5 * DAY) }),
  opencodeGo: reading('opencode-go', {
    session: win(51, 300, HOUR),
    weekly: win(33, 10_080, 3 * DAY)
  }),
  cursor: reading('cursor', { monthly: win(62, 43_200, 12 * DAY) }),
  grok: reading('grok', { weekly: win(88, 10_080, 6 * DAY) })
}
const MIXED_STORE: Partial<AppState> = {
  detectedAgentIds: ['claude', 'codex', 'gemini', 'opencode', 'kimi', 'cursor', 'muse'],
  statusBarItems: ['claude', 'codex', 'opencode-go', 'kimi', 'muse', ...CHROME],
  rateLimits: MIXED_LIMITS
}
const shot = ({ detectedAgentIds, ...store }: Partial<AppState>, width = 560) =>
  defineFixture({
    width,
    store: {
      detectedAgentIds,
      localDetectedAgentIdsByContext: detectedAgentIds
        ? { [LOCAL_NATIVE_HOST_SCOPE_KEY]: detectedAgentIds, [ALL_AGENTS_KEY]: detectedAgentIds }
        : {},
      // Changing the disabled agents drops the seeded list, as in the app; answer the re-check.
      ensureDetectedAgents: async () => {
        if (!detectedAgentIds) {
          return new Promise(() => {})
        }
        useAppStore.setState({
          detectedAgentIds,
          localDetectedAgentIdsByContext: {
            [LOCAL_NATIVE_HOST_SCOPE_KEY]: detectedAgentIds,
            [ALL_AGENTS_KEY]: detectedAgentIds
          },
          isDetectingAgents: false,
          isDetectingLocalAgentsByContext: {}
        })
        return detectedAgentIds
      },
      statusBarVisible: true,
      statusBarUsageMode: 'compact',
      usagePercentageDisplay: 'used',
      statusBarUsageFormat: { template: '' },
      isDetectingAgents: false,
      isDetectingLocalAgentsByContext: {},
      settings: getDefaultSettings('/tmp'),
      ...store
    },
    render: () => (
      <div className="bg-background text-foreground">
        <div className="settings-view-shell p-4">
          <SettingsGroup title="Window & sidebar">
            <AppearanceStatusBarSetting forceVisible={false} />
          </SettingsGroup>
        </div>
        <StatusBar floatingTerminalOpen={false} />
      </div>
    )
  })

export const typicalMixed = shot(MIXED_STORE)
export const noneInstalled = shot({
  detectedAgentIds: [],
  statusBarItems: ['claude', 'codex', ...CHROME],
  rateLimits: NO_USAGE
})
export const cursorSignInWithoutCli = shot({
  detectedAgentIds: [],
  statusBarItems: ['cursor', ...CHROME],
  rateLimits: { ...NO_USAGE, cursor: MIXED_LIMITS.cursor, cursorAuthConfigured: true }
})
export const onlyAiderInstalled = shot({
  detectedAgentIds: ['aider'],
  statusBarItems: ['claude', ...CHROME],
  rateLimits: NO_USAGE
})
export const detecting = shot({
  detectedAgentIds: null,
  isDetectingAgents: true,
  isDetectingLocalAgentsByContext: { [LOCAL_NATIVE_HOST_SCOPE_KEY]: true, [ALL_AGENTS_KEY]: true },
  statusBarItems: ['claude', 'codex', ...CHROME],
  rateLimits: createEmptyRateLimitState()
})
export const oneDisabledAgent = shot({
  detectedAgentIds: ['claude', 'codex', 'kimi'],
  statusBarItems: ['claude', 'codex', 'kimi', ...CHROME],
  rateLimits: MIXED_LIMITS,
  settings: { ...getDefaultSettings('/tmp'), disabledTuiAgents: ['codex'] }
})
export const allInstalled = shot({
  detectedAgentIds: Object.values(USAGE_STATUS_BAR_PROVIDER_AGENTS).map((agents) => agents[0]),
  statusBarItems: DEFAULT_STATUS_BAR_ITEMS,
  rateLimits: {
    ...MIXED_LIMITS,
    gemini: reading('gemini', { session: win(31, 300, 2 * HOUR) }),
    antigravity: reading('antigravity', { session: win(75, 300, 4 * HOUR) }),
    copilot: reading('copilot', { monthly: win(49, 43_200, 15 * DAY) }),
    zcode: reading('zcode', { weekly: win(24, 10_080, 3 * DAY) })
  }
})
export const narrow = shot(MIXED_STORE, 280)
