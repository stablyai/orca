import { join, resolve } from 'node:path'
import { afterEach, assert, expect, it, vi } from 'vitest'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { readClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { wslBridgePtyPresence } from '../../agent-hooks/wsl-relay/wsl-bridge-pty-presence'
import { paneKeyPtyId, ptyPaneKey, rememberPaneKeyForPty } from '../../ipc/pty/pane/key-state'
import { ptyOwnership } from '../../ipc/pty/provider/ownership-state'
import type { ClaudeRuntimeAuthPreparation } from '../../claude-accounts/runtime-auth/runtime-auth-types'
import { UsageReadingsStore } from '../readings/usage-readings-store'
import { RateLimitService } from './rate-limit-service'

vi.mock('../../wsl/discovery/distro-catalog', async (original) => ({
  ...(await original<object>()),
  getDefaultWslDistro: () => 'Ubuntu'
}))

const home = resolve('selected')
const auth: ClaudeRuntimeAuthPreparation = {
  configDir: home,
  envPatch: { CLAUDE_CONFIG_DIR: home },
  provenance: 'profile:personal',
  readingAccount: { accountId: 'personal', runtime: 'host', wslDistro: null }
}
const event = { configDir: home, fiveHour: { used_percentage: 32 }, sevenDay: null }
const service = () => {
  vi.stubEnv('HOME', getAppEnvironment().getPath('userData'))
  const limits = new RateLimitService()
  limits.setClaudeOAuthUsageEnabledResolver(() => true)
  limits.start({ fetchImmediately: false })
  return limits
}

afterEach(() => {
  vi.unstubAllEnvs()
})

it('keeps partial status-line windows for the selected home while initial auth is pending', async () => {
  const limits = service()
  const ready = Promise.withResolvers<ClaudeRuntimeAuthPreparation>()
  limits.setClaudeAuthPreparationResolver(() => ready.promise)
  limits.setReadingsStore(
    new UsageReadingsStore(join(getAppEnvironment().getPath('userData'), 'usage.json'))
  )
  try {
    limits.ingestLiveClaudeRateLimits(event)
    limits.ingestLiveClaudeRateLimits({
      ...event,
      configDir: resolve('other'),
      fiveHour: { used_percentage: 98 }
    })
    limits.ingestLiveClaudeRateLimits({
      ...event,
      fiveHour: null,
      sevenDay: { used_percentage: 17 }
    })
    ready.resolve(auth)
    expect((await limits.getState()).claude).toMatchObject({
      session: { usedPercent: 32 },
      weekly: { usedPercent: 17 },
      usageMetadata: { source: 'live-session', readingAccount: { accountId: 'personal' } }
    })
    const { series } = await limits.getUsageReadings()
    expect(Object.values(series).find((item) => item.windowMinutes === 300)?.points[0]?.[1]).toBe(
      32
    )
  } finally {
    limits.stop()
  }
})

it('drops a queued receipt after an account switch even when the folder is reused', async () => {
  const limits = service()
  const ready = Promise.withResolvers<ClaudeRuntimeAuthPreparation>()
  limits.setClaudeAuthPreparationResolver(() => ready.promise)
  try {
    limits.ingestLiveClaudeRateLimits(event)
    await limits.refreshForClaudeAccountChange('personal', { runtime: 'host' }, { skipFetch: true })
    ready.resolve(auth)
    expect((await limits.getState()).claude).toBeNull()
  } finally {
    limits.stop()
  }
})

const ubuntu = { runtime: 'wsl', wslDistro: 'Ubuntu' } as const
const ubuntuAuth: ClaudeRuntimeAuthPreparation = {
  ...ubuntu,
  configDir: '//wsl.localhost/Ubuntu/home/demo/.claude',
  envPatch: {},
  provenance: 'wsl:Ubuntu:system',
  readingAccount: { ...ubuntu, accountId: null }
}

it.each(['before', 'during'])(
  'recovers Ubuntu usage when a stopped-distro poll fails %s receipt resolution',
  async (timing) => {
    const limits = new RateLimitService()
    const stopped = Promise.withResolvers<ClaudeRuntimeAuthPreparation>()
    const awake = Promise.withResolvers<ClaudeRuntimeAuthPreparation>()
    limits.setClaudeOAuthUsageEnabledResolver(() => false)
    limits.setClaudeFetchTarget({ runtime: 'wsl' })
    limits.setClaudeAuthPreparationResolver(() => stopped.promise)
    limits.start({ fetchImmediately: false })
    const post = (percent: number) =>
      limits.ingestLiveClaudeRateLimits(
        { configDir: null, fiveHour: { used_percentage: percent }, sevenDay: null },
        { runtime: 'wsl', wslDistro: 'ubuntu' }
      )
    try {
      limits.setClaudeAuthPreparationResolver(() => awake.promise)
      if (timing === 'during') {
        post(46)
      }
      stopped.resolve({
        configDir: '',
        envPatch: {},
        provenance: 'profile:unavailable',
        usageError: 'WSL distro Ubuntu is not running.'
      })
      expect((await limits.getState()).claude?.status).toBe('unavailable')
      if (timing === 'before') {
        post(46)
      }
      awake.resolve(ubuntuAuth)
      expect((await limits.getState()).claude).toMatchObject({
        session: { usedPercent: 46 },
        usageMetadata: { source: 'live-session', readingAccount: ubuntuAuth.readingAccount }
      })
      post(54)
      expect(limits.usageReading('claude')?.session?.usedPercent).toBe(54)
    } finally {
      limits.stop()
    }
  }
)

it('does not replay a cold Windows System Default report into the selected WSL account', async () => {
  vi.stubEnv('CLAUDE_CONFIG_DIR', undefined)
  const limits = service()
  limits.setClaudeFetchTarget(ubuntu)
  limits.setClaudeAuthPreparationResolver(async () => ubuntuAuth)
  try {
    const report = readClaudeStatusLineRateLimits({
      fields: { configDir: '', paneKey: 'windows-pane' },
      payload: { rate_limits: { five_hour: { used_percentage: 91 } } }
    })
    assert(report)
    limits.ingestLiveClaudeRateLimits(report)
    expect((await limits.getState()).claude).toBeNull()
  } finally {
    limits.stop()
  }
})

it('matches each pane to the resolved default distro before and after auth', async () => {
  vi.stubEnv('CLAUDE_CONFIG_DIR', home)
  const limits = service()
  limits.setClaudeFetchTarget({ runtime: 'wsl' })
  const ready = Promise.withResolvers<ClaudeRuntimeAuthPreparation>()
  limits.setClaudeAuthPreparationResolver(() => ready.promise)
  const paneKey = 'tab:2accf54f-8f99-4f9b-8ffa-8ab707d9495e'
  const ptyId = 'claude-usage'
  const post = (percent: number) =>
    limits.ingestLiveClaudeRateLimits({
      paneKey,
      configDir: null,
      fiveHour: { used_percentage: percent },
      sevenDay: null
    })
  try {
    rememberPaneKeyForPty(ptyId, paneKey)
    ptyOwnership.set(ptyId, LOCAL_EXECUTION_HOST_ID)
    wslBridgePtyPresence.noteLive(ptyId, 'Debian')
    post(83)
    wslBridgePtyPresence.noteLive(ptyId, 'ubuntu')
    post(32)
    ready.resolve(ubuntuAuth)
    expect((await limits.getState()).claude).toMatchObject({
      session: { usedPercent: 32 },
      usageMetadata: { readingAccount: { runtime: 'wsl', wslDistro: 'Ubuntu', accountId: null } }
    })
    wslBridgePtyPresence.noteLive(ptyId, null)
    post(75)
    wslBridgePtyPresence.noteExited(ptyId)
    post(91)
    expect((await limits.getState()).claude?.session?.usedPercent).toBe(32)
  } finally {
    limits.stop()
    wslBridgePtyPresence.noteExited(ptyId)
    ptyOwnership.delete(ptyId)
    ptyPaneKey.delete(ptyId)
    paneKeyPtyId.delete(paneKey)
  }
})
