import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { AppState } from '../../../store/types'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { StatusBarUsageMode } from '#shared/status-bar/status-bar-usage-mode'
import { StatusBarUsageArea } from '../StatusBarUsageArea'
import { useStatusBarController } from '../composition/use-status-bar-controller'
import {
  emptyClaudeAccountsState,
  emptyCodexAccountsState
} from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'

const NOW = Date.now()
const HOUR = 3_600_000
const SESSION = 300
const WEEK = 10_080
const MONTH = 43_200

function win(usedPercent: number, windowMinutes: number, hours: number): RateLimitWindow {
  return { usedPercent, windowMinutes, resetsAt: NOW + hours * HOUR, resetDescription: null }
}

function reading(
  provider: ProviderRateLimits['provider'],
  windows: Partial<ProviderRateLimits>
): ProviderRateLimits {
  return {
    provider,
    session: null,
    weekly: null,
    updatedAt: NOW - 30_000,
    error: null,
    status: 'ok',
    ...windows
  }
}

const pool = (group: string, used: number, minutes: number, hours: number) => ({
  ...win(used, minutes, hours),
  name: `${group} ${minutes}`,
  group
})

const LAPTOP_USAGE = createEmptyRateLimitState({
  claude: reading('claude', {
    session: win(22, SESSION, 2),
    weekly: win(64, WEEK, 92),
    fableWeekly: win(31, WEEK, 92),
    planType: 'max'
  }),
  codex: reading('codex', {
    session: win(12, SESSION, 3),
    weekly: win(48, WEEK, 61),
    planType: 'pro'
  }),
  antigravity: reading('antigravity', {
    buckets: [
      pool('Gemini models', 9, SESSION, 3),
      pool('Gemini models', 36, WEEK, 120),
      pool('Claude and GPT models', 4, SESSION, 3),
      pool('Claude and GPT models', 18, WEEK, 120)
    ]
  }),
  grok: reading('grok', { weekly: win(14, WEEK, 44) }),
  opencodeGo: reading('opencode-go', {
    session: win(3, SESSION, 4),
    weekly: win(8, WEEK, 120),
    monthly: win(5, MONTH, 300)
  })
})

const AGENTS: TuiAgent[] = ['claude', 'codex', 'antigravity', 'grok']

function Harness(): React.JSX.Element | null {
  const controller = useStatusBarController(false)
  return controller ? (
    <div className="flex h-[640px] flex-col justify-end bg-background">
      <div
        data-orca-status-bar=""
        className="flex h-6 items-center gap-4 overflow-clip whitespace-nowrap bg-shell-frame px-3.5 text-xs [overflow-clip-margin:3px]"
      >
        <StatusBarUsageArea view={controller} menu={controller} />
      </div>
    </div>
  ) : null
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

async function openUsage(): Promise<void> {
  await wait(250)
  document
    .querySelector('[data-usage-trigger]')
    ?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
    )
  await wait(600)
}

async function pickBuildServer(): Promise<void> {
  await openUsage()
  document.querySelector<HTMLElement>('[data-usage-machine-trigger]')?.click()
  await wait(250)
  document.querySelector<HTMLElement>('[data-machine-option^="runtime:"]')?.click()
  // The bars show only after 300 ms.
  await wait(700)
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture machines need only id and name for labels.
const MACHINES = [
  { id: 'env-build-server', name: 'build-server' },
  { id: 'env-gpu-runner', name: 'gpu-runner' }
] as unknown as AppState['runtimeEnvironments']

function switchFixture(
  statusBarUsageMode: StatusBarUsageMode,
  interact: () => Promise<void>,
  store: Partial<AppState> = {},
  seedPlugin = false
) {
  return defineFixture({
    width: 640,
    store: {
      runtimeEnvironments: MACHINES,
      usageMachine: null,
      statusBarUsageMode,
      rateLimits: LAPTOP_USAGE,
      detectedAgentIds: AGENTS,
      ensureDetectedAgents: async () => AGENTS,
      settings: { ...getDefaultSettings('/tmp'), machineName: 'studio-laptop' },
      ...store
    },
    setup: () => {
      Reflect.set(window.api, 'claudeAccounts', {
        ...window.api.claudeAccounts,
        list: async () => emptyClaudeAccountsState()
      })
      Reflect.set(window.api, 'codexAccounts', {
        ...window.api.codexAccounts,
        list: async () => emptyCodexAccountsState()
      })
      if (seedPlugin) {
        Reflect.set(window.api, 'plugins', {
          ...window.api.plugins,
          usageState: async () => [
            { key: 'example/quota', title: 'Example quota', usedPercent: 37 }
          ],
          onUsageChanged: () => () => undefined
        })
      }
      // The picked machine never answers, so the roster keeps waiting.
      Reflect.set(window.api, 'runtimeEnvironments', {
        ...window.api.runtimeEnvironments,
        subscribe: () => new Promise(() => {})
      })
    },
    render: () => <Harness />,
    interact
  })
}

export const before = switchFixture('compact', openUsage)
export const withPluginUsage = switchFixture(
  'compact',
  openUsage,
  { usageMachine: LOCAL_EXECUTION_HOST_ID },
  true
)
export const waiting = switchFixture('compact', pickBuildServer)
export const waitingDetailed = switchFixture('verbose', pickBuildServer)
const PICKED = { usageMachine: toRuntimeExecutionHostId('env-build-server') }
export const firstOpening = switchFixture('compact', openUsage, PICKED)
export const firstOpeningDetailed = switchFixture('verbose', openUsage, PICKED)
