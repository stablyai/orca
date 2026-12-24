import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import type * as processHost from '@orca/process-host'
import { expect, it, vi } from 'vitest'
import type {
  AntigravityAccountUsage,
  ProviderRateLimits
} from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../shared/agent-accounts/host-system-default-usage'
import type { ClaudeManagedAccount } from '../../../../shared/agent-accounts/managed-account-types'
import { indexAccountUsageObservations } from '../../../../shared/agent-usage/rate-limits/account-usage-observations'
import { createGlobalSettingsFixture } from '../../../../shared/settings/global-settings-test-fixture'
import { AGY_HOST_SELECTION } from '../../../antigravity/agy-account-selection'
import {
  antigravitySignInReleased,
  startAntigravityChatSignIn
} from '../../../antigravity/antigravity-chat-sign-in'
import type { AutomaticSwitchAdapter } from '../../../providers/accounts/automatic-switch-adapter'
import { switchTargetHold } from '../../agent-session/installation/switch-target-hold'
import { bindTerminalLimitAvailability, watchLimitSignIn } from './terminal-limit-availability'
import {
  limitProjector,
  managedBackup,
  scopeProvider,
  type LimitScope,
  type LimitUsage
} from './terminal-limit-eligibility'

const processFixture = vi.hoisted((): { child?: unknown } => ({}))
vi.mock('@orca/process-host', async (original) => ({
  ...(await original<typeof processHost>()),
  spawnProcess: () => processFixture.child
}))

const T = 1_800_001
function reading(session: number | null, weekly?: number): ProviderRateLimits {
  return {
    provider: 'claude',
    status: 'ok',
    error: null,
    updatedAt: 0,
    session: { usedPercent: 100, resetsAt: session, windowMinutes: 300, resetDescription: null },
    weekly:
      weekly === undefined
        ? null
        : { usedPercent: 100, resetsAt: weekly, windowMinutes: 10080, resetDescription: null }
  }
}

it.each([
  [T - 1, 0, null, undefined, 0, 'blocked', T],
  [T, 0, null, undefined, 0, 'unknown', Infinity],
  [T - 1, 0, null, T + 100, 0, 'blocked', T + 100],
  [T, 0, null, T + 100, 0, 'blocked', T + 100],
  [T, 1, null, T + 100, 0, 'unknown', Infinity],
  [T - 1, 1, T + 100, undefined, 0, 'blocked', T],
  [T - 1, 0, T + 100, undefined, T + 200, 'blocked', T + 200],
  [T - 1, 0, T + 200, undefined, T + 100, 'blocked', T + 200],
  [T + 200, 0, T + 200, undefined, T + 100, 'unknown', Infinity]
] as const)(
  'projects backup at %i with authentication %i and reset %s',
  (now, auth, session, weekly, cooldown, state, end) => {
    expect(
      managedBackup(
        reading(session, weekly),
        { lastAuthenticatedAt: auth },
        undefined,
        cooldown,
        now
      )
    ).toEqual([state, end])
  }
)

function lanes() {
  let observed = indexAccountUsageObservations<ProviderRateLimits>(null, [])
  let accounts: AntigravityAccountUsage[] = []
  const settings = createGlobalSettingsFixture({ activeClaudeManagedAccountId: 'a' })
  const service: LimitUsage = {
    cachedAccountUsage: () => observed,
    cachedAntigravityAccounts: () => accounts,
    cachedUsageRevision: () => 0,
    onStateChange: () => () => {},
    onUsageChange: () => () => {}
  }
  const adapter = (provider: 'claude' | 'antigravity'): AutomaticSwitchAdapter => ({
    provider,
    label: provider,
    after: () => settings.automaticAccountSwitchFloors?.[provider] ?? 0,
    idle: () => true,
    stateKey: () => '',
    switch: async () => ({ stopped: 'person_or_newer_work' }),
    targetHold: switchTargetHold(
      provider,
      () => settings,
      () => service
    )
  })
  return {
    settings,
    projection: (scope: LimitScope, now = 1) =>
      limitProjector(
        settings,
        service,
        now
      )(scope, adapter(scopeProvider(scope) === 'claude' ? 'claude' : 'antigravity')),
    system: (value: ProviderRateLimits) => {
      observed = indexAccountUsageObservations(
        {
          ...value,
          usageMetadata: {
            ...value.usageMetadata,
            readingAccount: { accountId: null, runtime: 'host', wslDistro: null }
          }
        },
        []
      )
    },
    roster: (value: AntigravityAccountUsage[]) => {
      accounts = value
    }
  }
}

it('separates default-account holds, covered backup usage and deadlines from the selected Claude account', () => {
  const h = lanes()
  const backup: ClaudeManagedAccount = {
    id: 'b',
    email: 'b@test.invalid',
    managedAuthPath: '/tmp/b',
    authMethod: 'subscription-oauth',
    createdAt: 0,
    updatedAt: 0,
    lastAuthenticatedAt: 0
  }
  h.settings.claudeManagedAccounts = [backup]
  h.system(reading(100))
  const first = h.projection('claude')
  expect(first.next).toBe(100)
  h.system(reading(200))
  expect(h.projection('claude')).toEqual({ tuple: first.tuple, next: 200 })
  h.system(reading(null))
  expect(h.projection('claude')).toEqual({ tuple: first.tuple, next: T })
  h.settings.accountCooldowns = { claude: { [HOST_SYSTEM_DEFAULT_USAGE_IDS.claude]: T + 50 } }
  expect(h.projection('claude').next).toBe(T + 50)
  h.settings.accountCooldowns = {}
  const open = { ...reading(null), session: { ...reading(null).session!, usedPercent: 50 } }
  h.system({ ...open, fableWeekly: reading(300).session })
  const fable = h.projection('fable')
  const ordinary = h.projection('claude')
  expect(ordinary.next).toBe(T)
  expect(fable.next).toBe(300)
  h.system(open)
  expect(h.projection('claude')).toEqual(ordinary)
  expect(h.projection('fable').tuple).not.toEqual(fable.tuple)
  h.system({
    ...reading(200),
    extraUsage: {
      unit: 'credits',
      balance: 7,
      unlimited: false,
      enabled: true,
      disabledReason: null,
      resetsAt: null
    }
  })
  expect(h.projection('claude').tuple).not.toEqual(first.tuple)
  h.system({ ...open, status: 'error', usageMetadata: { signedOutAt: 1 } })
  const signedOut = h.projection('claude')
  expect(signedOut.tuple).toContain('signed-out')
  backup.lastAuthenticatedAt = 2
  expect(h.projection('claude').tuple).not.toContain('signed-out')
  h.settings.claudeManagedAccounts.push({ ...backup, id: 'guest', managedAuthRuntime: 'wsl' })
  expect(h.projection('claude').tuple).not.toContain('guest')
  h.settings.automaticAccountSwitchFloors = { claude: 15, codex: 20 }
  expect(h.projection('claude').tuple[0]).toBe(15)
})

it('projects Antigravity quota groups and credential changes independently', () => {
  const h = lanes()
  const select = (updatedAt: number) =>
    AGY_HOST_SELECTION.note({
      selectedAccountId: 'a',
      accounts: [
        { id: 'a', email: null },
        { id: 'b', email: null, updatedAt }
      ]
    })
  const groups = () => (['gemini', '3p', 'all'] as const).map((scope) => h.projection(scope))
  try {
    select(1)
    h.roster([{ accountId: 'b', active: false, email: null, rateLimits: null }])
    const open = groups()
    h.settings.accountCooldowns = { antigravity: { 'b:gemini': 20 } }
    const gemini = groups()
    expect(gemini.map(({ next }) => next)).toEqual([20, Infinity, 20])
    expect(gemini[1]).toEqual(open[1])
    h.settings.accountCooldowns.antigravity = { 'b:3p': 30 }
    expect(groups().map(({ next }) => next)).toEqual([Infinity, 30, 30])
    h.settings.accountCooldowns.antigravity = { 'b:all': 40 }
    expect(groups().map(({ next }) => next)).toEqual([40, 40, 40])
    const before = groups().map(({ tuple }) => tuple)
    select(2)
    expect(groups().map(({ tuple }) => tuple)).not.toEqual(before)
    const signedIn = groups()
    h.settings.antigravityChatAuth = { method: 'gemini-api-key' }
    expect(
      groups().every(({ tuple }, i) => tuple.some((value, j) => value !== signedIn[i].tuple[j]))
    ).toBe(true)
  } finally {
    AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
  }
})

it('observes release after the last Antigravity status and ignores settlement after unsubscription', async () => {
  const h = lanes()
  const drain = async () => {
    for (let i = 0; i < 8; i++) {
      await Promise.resolve()
    }
  }
  for (const disposeEarly of [false, true]) {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
      stdin: new PassThrough(),
      kill: vi.fn()
    })
    processFixture.child = child
    const finish = Promise.withResolvers<void>()
    const events: unknown[] = []
    const open = h.projection('all').tuple
    const unsubscribe = watchLimitSignIn(() => events.push(h.projection('all').tuple))
    startAntigravityChatSignIn(
      { agy: async () => ({ command: 'agy', env: {} }), signedIn: () => finish.promise },
      'test'
    )
    await drain()
    const held = h.projection('all').tuple
    expect(held).not.toEqual(open)
    child.emit('close', 0, null)
    await drain()
    expect(events.at(-1)).toEqual(held)
    if (disposeEarly) {
      unsubscribe()
    }
    const released = antigravitySignInReleased()
    finish.resolve()
    await released
    expect(events.at(-1)).toEqual(disposeEarly ? held : open)
    unsubscribe()
  }
})

it('routes only relevant settings and disposes listeners', () => {
  const state = createGlobalSettingsFixture()
  const getSettings = vi.fn(() => state)
  type Listen = NonNullable<
    Parameters<typeof bindTerminalLimitAvailability>[0]['onSettingsChanged']
  >
  let update: Parameters<Listen>[0] | undefined
  let dispose: (() => void) | undefined
  const refresh = vi.fn()
  const clearHolderSnapshots = vi.fn()
  const noteClaude = vi.fn()
  bindTerminalLimitAvailability(
    {
      getSettings,
      onSettingsChanged: (listener) => {
        update = listener
        return () => {
          update = undefined
        }
      }
    },
    {
      notePtyExited: () => {},
      bindAvailability: (_get, cleanup) => {
        dispose = cleanup
      },
      refreshAvailability: refresh
    },
    { clearHolderSnapshots },
    noteClaude
  )
  update?.({ appFontFamily: 'Geist' }, state)
  expect(refresh).not.toHaveBeenCalled()
  update?.({ codexShareHistoryAcrossAccounts: false }, state)
  expect(refresh).toHaveBeenLastCalledWith(new Set(['codex']))
  update?.({ activeClaudeManagedAccountId: 'b' }, state)
  expect(refresh).toHaveBeenLastCalledWith(new Set(['claude']))
  expect(noteClaude).toHaveBeenCalledOnce()
  update?.({ automaticAccountSwitching: false }, state)
  expect(clearHolderSnapshots).toHaveBeenCalledOnce()
  expect(refresh).toHaveBeenLastCalledWith()
  expect(getSettings).not.toHaveBeenCalled()
  dispose?.()
  expect(update).toBeUndefined()
})
