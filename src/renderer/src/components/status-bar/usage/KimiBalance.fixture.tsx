import { StatusBarUsageArea } from '../StatusBarUsageArea'
import { useStatusBarController } from '../composition/use-status-bar-controller'
import { setRendererUiLanguage } from '@/i18n/i18n'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import type { KimiBalance } from '#shared/agent-usage/kimi-api'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { ProviderDirectory } from '../../settings/accounts/account-provider'
import { KimiAccountsSection } from '../../settings/accounts/usage/KimiAccountsSection'
import { useKimiRefresh } from './use-kimi-refresh'
import { KimiChip } from './KimiChip'
import { KimiBalanceView, KimiMenu } from './KimiBalanceView'
import { UsageRosterPanel } from './UsageRosterPanel'
import { ProviderSegment } from './StatusBarProviderSegment'

const example: KimiBalance = {
  configured: true,
  automatic: false,
  hidden: false,
  preferenceRevision: 1,
  pendingAutomatic: null,
  entry: { currencyCode: 'CNY', total: 18.5, toppedUp: 15, granted: 3.5 },
  updatedAt: Date.now(),
  retryAt: null,
  error: null
}
const base = {
  session: null,
  weekly: null,
  monthly: null,
  status: 'ok' as const,
  error: null,
  updatedAt: Date.now()
}
const code: ProviderRateLimits = {
  ...base,
  provider: 'kimi',
  session: {
    usedPercent: 21,
    windowMinutes: 300,
    resetsAt: Date.now() + 3600000,
    resetDescription: null
  }
}
const deep: ProviderRateLimits = {
  ...base,
  provider: 'deepseek',
  prepaidBalance: {
    available: true,
    entries: [{ currencyCode: 'CNY', total: 42.5, toppedUp: 36, granted: 6.5 }]
  }
}
const noop = () => {}

function installFixture() {
  window.api.kimiApi = {
    read: async () => example,
    refresh: async () => example,
    visibility: async () => example,
    automatic: async () => example,
    replace: async () => example,
    onChange: () => noop
  }
}
function Footer() {
  const controller = useStatusBarController(false)
  return controller ? (
    <div className="flex items-center p-2">
      <StatusBarUsageArea view={controller} menu={controller} />
    </div>
  ) : null
}
export const narrow = defineFixture({
  width: 270,
  store: { statusBarVisible: true },
  setup: installFixture,
  render: () => <Footer />,
  interact: async (frame) => {
    for (let i = 0; i < 60; i++) {
      if (frame.querySelector('[data-usage-trigger] [data-kimi-chip]')) {
        return
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    }
    throw new Error('Configured balance did not reach status controller')
  }
})
const directory = {
  expanded: 'accounts-kimi-api',
  all: true,
  searchingSettings: false,
  reveal: noop,
  settings: () => null,
  add: () => null,
  signInNew: () => ({ start: noop, disabled: true }),
  signIn: () => null,
  revealAddition: noop
}
export const accounts = defineFixture({
  width: 640,
  setup: installFixture,
  interact: async (frame) => {
    for (let i = 0; i < 60; i++) {
      if (frame.querySelector('#kimi-api-automatic')) {
        return
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    }
    throw new Error('Configured balance did not reach Accounts')
  },
  render: () => (
    <div className="@container/providers p-5">
      <ProviderDirectory.Provider value={directory}>
        <KimiAccountsSection />
      </ProviderDirectory.Provider>
    </div>
  )
})

function ExampleKimiMenu() {
  const manual = useKimiRefresh(example.preferenceRevision, example.updatedAt)
  return <KimiMenu balance={example} manual={manual} mode="verbose" display="used" />
}

function roster(showApi: boolean) {
  return defineFixture({
    width: 500,
    render: () => (
      <div className="space-y-3 p-4">
        <div className="flex items-center gap-3 rounded border border-border px-3 py-1 text-xs">
          <ProviderSegment p={code} display="used" mode="verbose" />
          <ProviderSegment p={deep} display="used" mode="verbose" />
          {showApi && <KimiChip balance={example} footer />}
        </div>
        <DropdownMenu open modal={false}>
          <DropdownMenuTrigger asChild>
            <span className="sr-only">Usage</span>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-[440px]" variant="picker">
            <UsageRosterPanel
              localBalance={showApi && <ExampleKimiMenu />}
              providers={[code, deep]}
              display="used"
              statusBarUsageMode="verbose"
              isRefreshing={false}
              onRefresh={noop}
              onOpenProvider={noop}
              onSignIn={noop}
              canSignIn={() => false}
              onManageAccounts={noop}
              onUsageDetails={noop}
            />
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    )
  })
}
export const before = roster(false)
export const coexistence = roster(true)
function ChineseCases() {
  return (
    <div className="divide-y divide-border p-3">
      {[
        [36, 6.5, 42.5],
        [-5, 10, 10],
        [-5, 0, 0],
        [0.004, 0, 0.004],
        [10.004, 1.004, 11.008]
      ].map(([toppedUp, granted, total]) => (
        <KimiBalanceView
          key={total}
          balance={{ ...example, entry: { currencyCode: 'CNY', total, toppedUp, granted } }}
        />
      ))}
      <KimiBalanceView balance={{ ...example, error: 'invalid', entry: null, updatedAt: null }} />
    </div>
  )
}
export const chinese = defineFixture({
  width: 380,
  interact: async (frame) => {
    await setRendererUiLanguage('zh')
    for (let i = 0; i < 60; i++) {
      if (frame.textContent?.includes('代金券')) {
        return
      }
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
    }
    throw new Error('Chinese catalog did not load')
  },
  render: () => <ChineseCases />
})
export const amounts = defineFixture({
  width: 460,
  render: () => (
    <div className="divide-y divide-border p-4">
      <KimiBalanceView
        balance={{
          ...example,
          entry: { currencyCode: 'CNY', total: 0.004, toppedUp: 0.004, granted: 0 }
        }}
      />
      <KimiBalanceView
        balance={{ ...example, entry: { currencyCode: 'CNY', total: 0, toppedUp: -5, granted: 0 } }}
      />
      <KimiBalanceView balance={{ ...example, error: 'network' }} />
      <KimiBalanceView
        balance={{ ...example, entry: null, updatedAt: null, error: 'unauthorized' }}
      />
    </div>
  )
})
