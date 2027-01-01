import { defineFixture } from '../../../component-fixtures/component-fixture'
import { createEmptyRateLimitState } from '#shared/agent-usage/rate-limits/rate-limit-state-factory'
import type {
  AntigravityAccountState,
  AntigravityAccountSummary
} from '#shared/agent-accounts/antigravity/antigravity-account-types'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { AntigravitySwitcherMenu } from './AntigravitySwitcherMenu'
import type { OwnerUsageRateLimits } from '../usage/use-owner-usage-rate-limits'

const NOW = Date.now()
const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

function antigravityLimits(
  geminiPercent: number,
  claudePercent: number,
  account: { id: string | null; email: string | null } | undefined,
  updatedAgoMs = 5 * 60_000
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: {
      usedPercent: Math.max(geminiPercent, claudePercent),
      windowMinutes: 10_080,
      resetsAt: NOW + 5 * DAY + 10 * HOUR,
      resetDescription: null
    },
    buckets: [
      {
        name: 'Gemini models',
        group: 'Gemini models',
        usedPercent: geminiPercent,
        windowMinutes: 10_080,
        resetsAt: NOW + 5 * DAY + 10 * HOUR,
        resetDescription: null
      },
      {
        name: 'Claude/GPT models',
        group: 'Claude/GPT models',
        usedPercent: claudePercent,
        windowMinutes: 10_080,
        resetsAt: NOW + 5 * DAY + 3 * HOUR,
        resetDescription: null
      },
      {
        name: 'Claude/GPT models',
        group: 'Claude/GPT models',
        usedPercent: Math.min(claudePercent, 25),
        windowMinutes: 300,
        resetsAt: NOW + 2 * HOUR,
        resetDescription: null
      }
    ],
    updatedAt: NOW - updatedAgoMs,
    error: null,
    status: 'ok',
    usageMetadata: {
      source: 'cli',
      attemptedSources: ['cli'],
      ...(account ? { account } : {})
    }
  }
}

function chatBilledLimits(
  chatBilledMethod: 'gemini-api-key' | 'agent-platform'
): ProviderRateLimits {
  return {
    provider: 'antigravity',
    session: null,
    weekly: null,
    updatedAt: NOW - 5 * 60_000,
    error: null,
    status: 'unavailable',
    usageMetadata: { chatBilledMethod }
  }
}

type SampleAccount = {
  id: string
  email: string | null
  displayName?: string
  geminiPercent: number | null
  claudePercent?: number
  updatedAgoMs?: number
  limits?: ProviderRateLimits
}

function makeSummary(account: SampleAccount): AntigravityAccountSummary {
  return {
    id: account.id,
    email: account.email,
    ...(account.displayName ? { displayName: account.displayName } : {}),
    subject: `${account.id}-sub`,
    authMethod: 'oauth-personal',
    createdAt: NOW - DAY,
    updatedAt: NOW - HOUR
  }
}

function buildFixture({
  accounts,
  asSubmenu = false,
  chatBilledMethod
}: {
  accounts: SampleAccount[]
  asSubmenu?: boolean
  chatBilledMethod?: 'gemini-api-key' | 'agent-platform'
}) {
  const active = accounts[0]
  const activeLimits = chatBilledMethod
    ? chatBilledLimits(chatBilledMethod)
    : (active?.limits ??
      antigravityLimits(
        active?.geminiPercent ?? 100,
        active?.claudePercent ?? 0,
        active ? { id: active.id, email: active.email } : { id: null, email: 'kelvin@example.com' }
      ))
  const antigravityAccounts: AntigravityAccountUsage[] = accounts.map((account, index) => ({
    accountId: account.id,
    email: account.email,
    ...(account.displayName ? { displayName: account.displayName } : {}),
    active: index === 0,
    selected: index === 0,
    rateLimits:
      account.limits ??
      (account.geminiPercent === null
        ? null
        : antigravityLimits(
            account.geminiPercent,
            account.claudePercent ?? 12,
            { id: account.id, email: account.email },
            account.updatedAgoMs ?? (index === 0 ? 5 * 60_000 : 18 * 60_000)
          ))
  }))
  const rateLimits = createEmptyRateLimitState({
    antigravity: activeLimits,
    antigravityAccounts
  })
  const listedState: AntigravityAccountState = {
    accounts: accounts.map(makeSummary),
    activeAccountId: active?.id ?? null,
    selectedAccountId: active?.id ?? null,
    currentAccount: {
      email: active?.email ?? 'kelvin@example.com',
      subject: active ? `${active.id}-sub` : 'unsaved-sub',
      authMethod: 'oauth-personal',
      identityKnown: true
    }
  }
  const ownerUsage: OwnerUsageRateLimits = {
    owner: { target: { kind: 'local' }, wslHostDistro: null },
    rateLimits,
    accounts: null,
    remoteOwner: null,
    refreshRemote: null
  }
  return defineFixture({
    width: 520,
    store: { rateLimits },
    setup: () => {
      window.api.runtime.call = async ({ method }) => ({
        id: 'antigravity-accounts',
        ok: true,
        _meta: { runtimeId: 'fixture' },
        result: method === 'accounts.antigravityList' ? listedState : null
      })
    },
    render: () => (
      <div className="flex h-[560px] items-end bg-background p-3">
        {asSubmenu ? (
          <DropdownMenu defaultOpen modal={false}>
            <DropdownMenuTrigger>Usage</DropdownMenuTrigger>
            <DropdownMenuContent>
              <AntigravitySwitcherMenu
                antigravity={activeLimits}
                ownerUsage={ownerUsage}
                asSubmenu
                triggerContent="Antigravity"
              />
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <AntigravitySwitcherMenu antigravity={activeLimits} ownerUsage={ownerUsage} />
        )}
      </div>
    ),
    interact: async (frame) => {
      if (asSubmenu) {
        const trigger = frame.ownerDocument.querySelector<HTMLElement>(
          '[data-slot="dropdown-menu-sub-trigger"]'
        )
        trigger?.focus()
        trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
        await new Promise((resolve) => setTimeout(resolve, 150))
        return
      }
      frame
        .querySelector<HTMLButtonElement>('button[aria-label]')
        ?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
      await new Promise((resolve) => setTimeout(resolve, 150))
    }
  })
}

const MULTI_ACCOUNTS: SampleAccount[] = [
  { id: 'acc-1', email: 'brennan@work.com', geminiPercent: 100, claudePercent: 0 },
  {
    id: 'acc-2',
    email: 'brennan.personal@gmail.com',
    geminiPercent: 24,
    claudePercent: 10,
    updatedAgoMs: 14 * 60_000
  },
  { id: 'acc-3', email: 'team.sandbox@company.dev', geminiPercent: null }
]

const NAMED_ACCOUNTS: SampleAccount[] = [
  {
    id: 'acc-1',
    email: 'brennan@work.com',
    displayName: 'Work Pro',
    geminiPercent: 100,
    claudePercent: 0
  },
  {
    id: 'acc-2',
    email: 'brennan.personal@gmail.com',
    displayName: 'Personal',
    geminiPercent: 24,
    claudePercent: 10,
    updatedAgoMs: 14 * 60_000
  },
  { id: 'acc-3', email: 'team.sandbox@company.dev', geminiPercent: null }
]

const MIXED_QUOTA_ACCOUNTS: SampleAccount[] = [
  {
    id: 'mix-1',
    email: 'gemini.only@work.com',
    geminiPercent: 28,
    limits: {
      provider: 'antigravity',
      session: null,
      weekly: null,
      buckets: [
        {
          name: 'Gemini models',
          group: 'Gemini models',
          usedPercent: 28,
          windowMinutes: 300,
          resetsAt: NOW + 42 * 60_000,
          resetDescription: null
        },
        {
          name: 'Gemini models',
          group: 'Gemini models',
          usedPercent: 0,
          windowMinutes: 10_080,
          resetsAt: null,
          resetDescription: null
        }
      ],
      updatedAt: NOW - 2 * 60_000,
      error: null,
      status: 'ok',
      usageMetadata: {
        source: 'cli',
        attemptedSources: ['cli'],
        account: { id: 'mix-1', email: 'gemini.only@work.com' }
      }
    }
  },
  {
    id: 'mix-2',
    email: 'claude.pool@gmail.com',
    geminiPercent: 64,
    limits: {
      provider: 'antigravity',
      session: null,
      weekly: null,
      buckets: [
        {
          name: 'Claude/GPT models',
          group: 'Claude/GPT models',
          usedPercent: 0,
          windowMinutes: 300,
          resetsAt: null,
          resetDescription: null
        },
        {
          name: 'Claude/GPT models',
          group: 'Claude/GPT models',
          usedPercent: 64,
          windowMinutes: 10_080,
          resetsAt: NOW + 3 * DAY + 16 * HOUR,
          resetDescription: null
        }
      ],
      updatedAt: NOW - DAY,
      error: null,
      status: 'ok',
      usageMetadata: {
        source: 'cli',
        attemptedSources: ['cli'],
        account: { id: 'mix-2', email: 'claude.pool@gmail.com' }
      }
    }
  },
  {
    id: 'mix-3',
    email: 'alexander.volkov.team@example.com',
    geminiPercent: 45,
    limits: {
      provider: 'antigravity',
      session: null,
      weekly: null,
      buckets: [
        {
          name: 'Gemini models',
          group: 'Gemini models',
          usedPercent: 45,
          windowMinutes: 300,
          resetsAt: NOW + 80 * 60_000,
          resetDescription: null
        },
        {
          name: 'Gemini models',
          group: 'Gemini models',
          usedPercent: 14,
          windowMinutes: 10_080,
          resetsAt: NOW + 5 * DAY + 9 * HOUR,
          resetDescription: null
        }
      ],
      updatedAt: NOW - 14 * 60_000,
      error: null,
      status: 'ok',
      usageMetadata: {
        source: 'cli',
        attemptedSources: ['cli'],
        account: { id: 'mix-3', email: 'alexander.volkov.team@example.com' }
      }
    }
  }
]

export const multipleAccounts = buildFixture({ accounts: MULTI_ACCOUNTS })
export const mixedQuotas = buildFixture({ accounts: MIXED_QUOTA_ACCOUNTS })
export const namedAccounts = buildFixture({ accounts: NAMED_ACCOUNTS })
export const singleAccount = buildFixture({ accounts: MULTI_ACCOUNTS.slice(0, 1) })
export const noSavedAccounts = buildFixture({ accounts: [] })
export const submenu = buildFixture({ accounts: MULTI_ACCOUNTS, asSubmenu: true })
export const chatApiKeySingleAccount = buildFixture({
  accounts: MULTI_ACCOUNTS.slice(0, 1),
  chatBilledMethod: 'gemini-api-key'
})
