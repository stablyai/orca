import { EventEmitter } from 'node:events'
import { resolve } from 'node:path'
import type { BrowserWindow } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createEmptyRateLimitState } from '../../../../../shared/agent-usage/rate-limits/rate-limit-state-factory'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { applyAutomaticAccountSwitchSettingsUpdate } from '../../../../persistence/applying-settings/automatic-account-switch-settings-update'
import type { RuntimeAccountsStreamSnapshot } from '../../../agent-session/environment/runtime-account-snapshot'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { hasMiniMaxSessionCookie } from '../../../../minimax/minimax-cookie-store'
import { RuntimeAccountController } from '../../../agent-session/environment/runtime-account-controller'
import { RateLimitService } from '../../../../rate-limits/service/rate-limit-service'
import type { RpcContext } from '../../core'
import { ACCOUNT_SUBSCRIPTION_METHOD } from './account-subscription-method'

vi.mock('../../../../minimax/minimax-cookie-store', () => ({
  hasMiniMaxSessionCookie: vi.fn(async () => false)
}))
vi.mock('../../../../minimax/minimax-api-key-store', () => ({
  hasMiniMaxApiKey: async () => false
}))
vi.mock('../../../../zcode/zcode-plan-api-key-store', () => ({
  hasZcodePlanApiKey: async () => false
}))
vi.mock('../../../../deepseek/deepseek-api-key-store', () => ({
  hasDeepSeekApiKey: async () => false
}))
vi.mock('../../../../bf16/bf16-api-key-store', () => ({
  hasBf16ApiKey: async () => false
}))
vi.mock('../../../../rate-limits/providers/claude/claude-active-usage-fetch', () => ({
  fetchActiveClaudeRateLimits: async () => reading('claude')
}))
vi.mock('../../../../rate-limits/providers/claude/claude-managed-account-usage', () => ({
  fetchInactiveClaudeAccountUsage: async () => reading('claude')
}))
vi.mock('../../../../rate-limits/providers/codex/codex-fetcher', () => ({
  fetchCodexRateLimits: async () => reading('codex')
}))

const now = Date.parse('2026-06-02T12:00:00Z')
const resetsAt = now + 3_600_000
const configDir = resolve('fixture-selected')

function reading(provider: 'claude' | 'codex'): ProviderRateLimits {
  return {
    provider,
    session: { usedPercent: 10, windowMinutes: 300, resetsAt, resetDescription: null },
    weekly: null,
    updatedAt: now,
    error: null,
    status: 'ok'
  }
}

function usageWindow(visible = true) {
  const send = vi.fn<(channel: string, payload: unknown) => void>()
  const window = Object.assign(new EventEmitter(), {
    isVisible: () => visible,
    isMinimized: () => false,
    isDestroyed: () => false,
    isFocused: () => false,
    webContents: { send },
    show() {
      visible = true
      window.emit('show')
    }
  })
  return {
    send,
    show: window.show,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture implements the queried window methods.
    window: window as unknown as BrowserWindow
  }
}

// Guard the 2,000 usage rows and 2,000 roster rows sent per live receipt in #55174.
it('sends one usage row for one change with 1,000 cached accounts per provider', async () => {
  vi.useFakeTimers()
  vi.setSystemTime(now)
  const service = new RateLimitService()
  const abort = new AbortController()
  const streams: Promise<void>[] = []
  try {
    const accounts = Array.from({ length: 1_000 }, (_, index) => ({
      id: String(index),
      email: `account${index}@example.invalid`,
      authMethod: 'subscription-oauth' as const,
      createdAt: now,
      updatedAt: now,
      lastAuthenticatedAt: now
    }))
    const claudeRoster = vi.fn(() => accounts)
    const codexRoster = vi.fn(() =>
      accounts.map(({ id }) => ({
        id,
        resolveHome: () => ({
          kind: 'ready' as const,
          managedHomePath: resolve(id),
          backendUsageOnly: true
        })
      }))
    )
    service.setProviderUsagePolicyResolver(() => 'enabled')
    let experiment = true
    service.setAccountUsageDeltasEnabled(() => experiment)
    service.setInactiveClaudeAccountsResolver(claudeRoster)
    service.setInactiveCodexAccountsResolver(codexRoster)
    service.setClaudeAuthPreparationResolver(async () => ({
      configDir,
      envPatch: { CLAUDE_CONFIG_DIR: configDir },
      provenance: 'selected'
    }))
    await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null })
    await service.fetchInactiveClaudeAccountsOnOpen()
    await service.fetchInactiveCodexAccountsOnOpen()
    await vi.advanceTimersByTimeAsync(0)

    const { window, send: desktop } = usageWindow()
    service.attach(window)

    const controller = new RuntimeAccountController()
    const listClaude = vi.fn(() => ({ accounts, activeAccountId: null }))
    const listCodex = vi.fn(async () => ({ accounts, activeAccountId: null }))
    const renames = new EventEmitter()
    controller.setServices({
      rateLimits: service,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: snapshots use only listAccounts and onAccountRenamed.
      claudeAccounts: {
        listAccounts: listClaude,
        listAccountsAsync: listClaude,
        withSystemDefaultSignInStatus: async (state: unknown) => state,
        onAccountRenamed: (listener: () => void) => {
          renames.on('rename', listener)
          return () => renames.off('rename', listener)
        }
      } as unknown as Parameters<typeof controller.setServices>[0]['claudeAccounts'],
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: snapshots use only listAccounts and onAccountRenamed.
      codexAccounts: {
        listAccounts: listCodex,
        onAccountRenamed: () => () => {}
      } as unknown as Parameters<typeof controller.setServices>[0]['codexAccounts']
    })
    const cleanups = new Map<string, () => void>()
    const runtime = {
      onAccountsChanged: controller.onChanged.bind(controller),
      getUsageRateLimits: () => service,
      getAccountsStreamSnapshot: controller.getStreamSnapshot.bind(controller),
      refreshAccountsForMobileSubscriber: async () => {},
      registerSubscriptionCleanup: (id: string, cleanup: () => void) => cleanups.set(id, cleanup),
      cleanupSubscription: (id: string) => {
        const cleanup = cleanups.get(id)
        cleanups.delete(id)
        cleanup?.()
      }
    }
    const subscribe = (capabilities?: string[]) => {
      const frames = vi.fn<(message: unknown) => void>()
      streams.push(
        ACCOUNT_SUBSCRIPTION_METHOD.handler(
          undefined,
          {
            // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture implements the subscription's runtime surface.
            runtime: runtime as unknown as RpcContext['runtime'],
            connectionId: 'fixture',
            caller: { kind: 'paired-device', deviceId: 'fixture' },
            signal: abort.signal,
            clientCapabilities: capabilities
          },
          frames
        )
      )
      return frames
    }

    const paired = subscribe(['accounts.usage-updates.v1'])
    await vi.advanceTimersByTimeAsync(0)
    const ready = paired.mock.calls[0]?.[0]
    expect(ready).toMatchObject({
      type: 'ready',
      snapshot: {
        claude: { accounts: { length: 1_000 } },
        codex: { accounts: { length: 1_000 } },
        rateLimits: {
          inactiveClaudeAccounts: { length: 1_000 },
          inactiveCodexAccounts: { length: 1_000 }
        }
      }
    })
    paired.mockClear()
    desktop.mockClear()
    claudeRoster.mockClear()
    codexRoster.mockClear()
    listClaude.mockClear()
    listCodex.mockClear()
    vi.mocked(hasMiniMaxSessionCookie).mockClear()
    const timers = vi.getTimerCount()

    service.ingestLiveClaudeRateLimits({
      configDir,
      fiveHour: { used_percentage: 71, resets_at: resetsAt / 1_000 },
      sevenDay: null
    })
    await vi.advanceTimersByTimeAsync(0)

    const update = expect.objectContaining({
      provider: 'claude',
      accountId: null,
      rateLimits: expect.objectContaining({ session: expect.objectContaining({ usedPercent: 71 }) })
    })
    expect(desktop.mock.calls.map(([channel]) => channel)).toEqual(['rateLimits:usageUpdate'])
    expect(desktop.mock.calls[0]?.[1]).toEqual([update])
    expect(paired.mock.calls).toEqual([
      [{ type: 'usageDelta', rosterRevision: 1, updates: [update] }]
    ])
    expect(ready).toMatchObject({ rosterRevision: 1 })
    expect(claudeRoster).not.toHaveBeenCalled()
    expect(codexRoster).not.toHaveBeenCalled()
    expect(listClaude).not.toHaveBeenCalled()
    expect(listCodex).not.toHaveBeenCalled()
    expect(hasMiniMaxSessionCookie).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(timers)

    const legacy = subscribe()
    await vi.advanceTimersByTimeAsync(0)
    expect(legacy.mock.calls[0]?.[0]).toMatchObject({ type: 'ready' })
    service.ingestLiveClaudeRateLimits({
      configDir,
      fiveHour: { used_percentage: 73, resets_at: resetsAt / 1_000 },
      sevenDay: null
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(legacy.mock.calls[1]?.[0]).toMatchObject({
      type: 'snapshot',
      snapshot: { rateLimits: { claude: { session: { usedPercent: 73 } } } }
    })

    const readCaptured = Promise.withResolvers<void>()
    const resumeRead = Promise.withResolvers<void>()
    const capture = service.getStateForAccountStream.bind(service)
    vi.spyOn(service, 'getStateForAccountStream').mockImplementationOnce(async () => {
      const read = await capture()
      readCaptured.resolve()
      await resumeRead.promise
      return read
    })
    renames.emit('rename')
    await readCaptured.promise
    service.ingestLiveClaudeRateLimits({
      configDir,
      fiveHour: { used_percentage: 75, resets_at: resetsAt / 1_000 },
      sevenDay: null
    })
    await vi.advanceTimersByTimeAsync(0)
    resumeRead.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(paired.mock.calls.at(-1)?.[0]).toMatchObject({
      type: 'snapshot',
      snapshot: { rateLimits: { claude: { session: { usedPercent: 75 } } } }
    })
    experiment = false
    paired.mockClear()
    desktop.mockClear()
    service.ingestLiveClaudeRateLimits({
      configDir,
      fiveHour: { used_percentage: 77, resets_at: resetsAt / 1_000 },
      sevenDay: null
    })
    await vi.advanceTimersByTimeAsync(0)
    expect(desktop.mock.calls.map(([channel]) => channel)).toEqual(['rateLimits:update'])
    expect(paired.mock.calls[0]?.[0]).toMatchObject({
      type: 'snapshot',
      snapshot: { rateLimits: { claude: { session: { usedPercent: 77 } } } }
    })
    expect(paired.mock.calls[0]?.[0]).not.toHaveProperty('rosterRevision')
  } finally {
    abort.abort()
    await Promise.all(streams)
    service.stop()
    vi.restoreAllMocks()
    vi.useRealTimers()
  }
})

it('publishes committed pause replacements without rebuilding the roster', async () => {
  expect(ACCOUNT_SUBSCRIPTION_METHOD).toMatchObject({
    permission: 'workspace',
    share: 'not-shared'
  })
  let settings = { ...getDefaultSettings('/fixture'), automaticAccountSwitching: false }
  type SettingsListener = (updates: Partial<GlobalSettings>, settings: GlobalSettings) => void
  const listeners = new Set<SettingsListener>()
  const readIds = vi.fn(() => settings.pausedAccounts)
  const commit = (
    requested: Partial<GlobalSettings> & { experimentalAccountSwitching?: boolean }
  ) => {
    const updates = { ...requested }
    applyAutomaticAccountSwitchSettingsUpdate(settings, requested, updates)
    settings = { ...settings, ...updates }
    listeners.forEach((listener) =>
      listener(updates, {
        ...settings,
        get pausedAccounts() {
          return readIds()
        }
      })
    )
  }
  const cleanups = new Map<string, () => void>()
  const snapshot = Promise.withResolvers<RuntimeAccountsStreamSnapshot>()
  const getRoster = vi.fn(() => snapshot.promise)
  const refresh = vi.fn(async () => {})
  const fullProjection = vi.fn()
  const release = (id: string) => {
    const cleanup = cleanups.get(id)
    cleanups.delete(id)
    cleanup?.()
  }
  const runtime = {
    onAccountsChanged: () => () => {},
    getUsageRateLimits: () => ({
      accountUsageDeltasEnabled: () => true,
      getAccountRefreshGenerations: () => [0, 0]
    }),
    getAccountsStreamSnapshot: getRoster,
    refreshAccountsForMobileSubscriber: refresh,
    registerSubscriptionCleanup: (id: string, cleanup: () => void) => cleanups.set(id, cleanup),
    cleanupSubscription: release,
    getClientSettings: fullProjection
  }
  const store = {
    getSettings: () => ({
      automaticAccountSwitching: settings.automaticAccountSwitching,
      get pausedAccounts() {
        return readIds()
      }
    }),
    onSettingsChanged(listener: SettingsListener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
  type Frame = { type: string; subscriptionId?: string }
  const streams: Promise<void>[] = []
  const abort = new AbortController()
  const subscribe = (requireStore?: () => typeof store) => {
    const frames: Frame[] = []
    streams.push(
      ACCOUNT_SUBSCRIPTION_METHOD.handler(
        undefined,
        {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture implements the stream boundary.
          runtime: {
            ...runtime,
            ...(requireStore ? { requireStore } : {})
          } as unknown as RpcContext['runtime'],
          signal: abort.signal,
          clientCapabilities: ['accounts.usage-updates.v1']
        },
        (frame) => {
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler emits typed frames.
          frames.push(frame as Frame)
        }
      )
    )
    return frames
  }
  try {
    const enabled = subscribe(() => store)
    const missing = subscribe()
    const throwing = subscribe(() => {
      throw new Error('Store unavailable')
    })
    commit({
      automaticAccountSwitching: true,
      pausedAccounts: { codex: ['saved', 'saved'], claude: ['other'] }
    })
    expect(listeners.size).toBe(0)
    const empty = { accounts: [], activeAccountId: null }
    snapshot.resolve({
      snapshot: { claude: empty, codex: empty, rateLimits: createEmptyRateLimitState() },
      generations: [0, 0],
      usageRevision: 0
    })
    await Promise.resolve()
    expect(enabled[0]).toMatchObject({
      type: 'ready',
      rosterRevision: 1,
      switching: {
        automaticAccountSwitching: true,
        pausedAccounts: { codex: ['saved'], claude: ['other'] }
      }
    })
    for (const frames of [missing, throwing]) {
      expect(frames[0]).toMatchObject({ type: 'ready', rosterRevision: 1 })
      expect(frames[0]).not.toHaveProperty('switching')
    }
    readIds.mockClear()
    commit({ machineName: 'Fixture' })
    expect(readIds).not.toHaveBeenCalled()
    commit({ automaticAccountSwitching: true, pausedAccounts: { codex: ['saved'] } })
    expect(enabled).toHaveLength(1)
    commit({ claudeManagedAccounts: [] })
    commit({ pausedAccounts: { codex: ['edited'] } })
    commit({ experimentalAccountSwitching: false })
    expect(enabled.slice(1)).toEqual([
      {
        type: 'switching',
        switching: { automaticAccountSwitching: true, pausedAccounts: { codex: ['saved'] } }
      },
      {
        type: 'switching',
        switching: { automaticAccountSwitching: true, pausedAccounts: { codex: ['edited'] } }
      },
      { type: 'switching', switching: null }
    ])
    readIds.mockClear()
    const disabled = subscribe(() => store)
    await Promise.resolve()
    expect(disabled[0]).toMatchObject({ type: 'ready' })
    expect(disabled[0]).not.toHaveProperty('switching')
    commit({ pausedAccounts: { codex: ['retained'] } })
    expect(readIds).not.toHaveBeenCalled()
    expect(disabled).toHaveLength(1)
    release(disabled[0]?.subscriptionId ?? '')
    expect(listeners.size).toBe(1)
    commit({ automaticAccountSwitching: true })
    expect(enabled.at(-1)).toEqual({
      type: 'switching',
      switching: { automaticAccountSwitching: true, pausedAccounts: { codex: ['retained'] } }
    })
    expect(getRoster).toHaveBeenCalledTimes(4)
    expect(refresh).toHaveBeenCalledTimes(4)
    expect(fullProjection).not.toHaveBeenCalled()
  } finally {
    abort.abort()
    await Promise.all(streams)
  }
  expect(listeners.size).toBe(0)
  expect(cleanups.size).toBe(0)
})

describe('recovering account usage after a full snapshot fails', () => {
  let service: RateLimitService
  let miniMaxEnabled: boolean

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(now)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    service = new RateLimitService()
    miniMaxEnabled = true
    service.setAccountUsageDeltasEnabled(() => true)
    service.setProviderUsagePolicyResolver((provider) =>
      provider === 'claude' || (provider === 'minimax' && miniMaxEnabled) ? 'enabled' : 'disabled'
    )
    service.setClaudeAuthPreparationResolver(async () => ({
      configDir,
      envPatch: { CLAUDE_CONFIG_DIR: configDir },
      provenance: 'selected'
    }))
    await service.refreshClaudeForTarget({ runtime: 'host', wslDistro: null })
    await vi.advanceTimersByTimeAsync(0)
  })

  afterEach(() => {
    service.stop()
    vi.restoreAllMocks()
    vi.useRealTimers()
  })

  async function beginFullSnapshot() {
    const started = Promise.withResolvers<void>()
    const read = Promise.withResolvers<never>()
    vi.spyOn(service, 'getStateForAccountStream').mockImplementationOnce(() => {
      started.resolve()
      return read.promise
    })
    miniMaxEnabled = false
    service.reconcileProviderUsage({ triggerRefresh: false })
    await started.promise
    return read
  }

  function reportClaudeUsage() {
    service.ingestLiveClaudeRateLimits({
      configDir,
      fiveHour: { used_percentage: 71, resets_at: resetsAt / 1_000 },
      sevenDay: null
    })
  }

  it('flushes the hidden desktop buffer on resume after a failed full snapshot', async () => {
    const { window, send, show } = usageWindow(false)
    service.attach(window)
    reportClaudeUsage()
    await vi.advanceTimersByTimeAsync(0)
    expect(send).not.toHaveBeenCalled()

    const read = await beginFullSnapshot()
    read.reject(new Error('snapshot read failed'))
    await vi.advanceTimersByTimeAsync(0)
    show()

    expect(send.mock.calls).toEqual([
      [
        'rateLimits:usageUpdate',
        [
          expect.objectContaining({
            provider: 'claude',
            rateLimits: expect.objectContaining({
              session: expect.objectContaining({ usedPercent: 71 })
            })
          })
        ]
      ]
    ])
  })

  it('drains a usage update queued during a failed full snapshot without another trigger', async () => {
    const { window, send } = usageWindow()
    service.attach(window)
    const onUsage = vi.fn()
    const unsubscribe = service.onUsageChange(onUsage)
    try {
      const read = await beginFullSnapshot()
      reportClaudeUsage()
      await vi.advanceTimersByTimeAsync(0)
      expect(send).not.toHaveBeenCalled()

      read.reject(new Error('snapshot read failed'))
      await vi.advanceTimersByTimeAsync(0)

      const usage = expect.objectContaining({
        provider: 'claude',
        rateLimits: expect.objectContaining({
          session: expect.objectContaining({ usedPercent: 71 })
        })
      })
      expect(send.mock.calls).toEqual([['rateLimits:usageUpdate', [usage]]])
      expect(onUsage).toHaveBeenCalledExactlyOnceWith([usage], [usage], 1)
    } finally {
      unsubscribe()
    }
  })
})
