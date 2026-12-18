import { afterEach, expect, it, vi } from 'vitest'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { ClaudeRuntimeAuthService } from '../../claude-accounts/runtime-auth-service'
import {
  installClaudeObservedConfigDirs,
  installClaudeProfileRouter,
  installClaudeWslProfileRouter
} from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { notifyWslDiscoveryChanged } from '../../wsl/discovery/wsl-discovery-change'
import { RateLimitService } from './rate-limit-service'

const catalog = vi.hoisted((): { distro: string | null } => ({ distro: 'Ubuntu' }))
vi.mock('../../wsl/discovery/wsl-default-distro', () => ({
  resolveWslDefaultDistro: async () => catalog.distro,
  refreshWslDefaultDistro: async () => (catalog.distro ? 'fresh' : 'invalidated')
}))
vi.mock('../../wsl/discovery/distro-catalog', async (original) => ({
  ...(await original<object>()),
  getDefaultWslDistro: () => catalog.distro,
  getWslHomeAsync: async (name: string) => `\\\\wsl.localhost\\${name}\\home\\demo`
}))
vi.mock('../../startup/shell-environment/login-shell-environment', async (original) => ({
  ...(await original<object>()),
  resolveLoginShellEnvironment: async () => ({})
}))

const target = { runtime: 'wsl' } as const
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
let limits: RateLimitService

function start(running: () => Promise<boolean>) {
  const settings = getDefaultSettings(getAppEnvironment().getPath('userData'))
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const auth = new ClaudeRuntimeAuthService({ getSettings: () => settings }, running)
  limits = new RateLimitService()
  limits.setClaudeOAuthUsageEnabledResolver(() => false)
  limits.setClaudeFetchTarget(target)
  limits.setClaudeAuthPreparationResolver((selection) => auth.prepareForRateLimitFetch(selection))
  limits.start({ fetchImmediately: false })
  return auth
}

function post(distro: string, session: number, weekly?: number) {
  limits.ingestLiveClaudeRateLimits(
    {
      configDir: null,
      fiveHour: { used_percentage: session },
      sevenDay: weekly === undefined ? null : { used_percentage: weekly }
    },
    { runtime: 'wsl', wslDistro: distro.toLowerCase() }
  )
}

afterEach(() => {
  limits?.stop()
  vi.restoreAllMocks()
  vi.useRealTimers()
  catalog.distro = 'Ubuntu'
  installClaudeProfileRouter(undefined)
  installClaudeWslProfileRouter(undefined)
  installClaudeObservedConfigDirs(undefined)
})

it.each([
  { percent: 46, unavailable: true },
  { percent: 85, unavailable: true },
  { percent: 85, unavailable: false }
])(
  'isolates Debian from Ubuntu at $percent percent (intervening unavailable poll=$unavailable)',
  async ({ percent, unavailable }) => {
    let running = true
    start(async () => running)
    await settle()
    post('Ubuntu', percent, 87)
    expect(limits.usageReading('claude')?.weekly?.usedPercent).toBe(87)
    if (unavailable) {
      running = false
      await limits.refreshClaudeForTarget(target, true)
    }
    catalog.distro = 'Debian'
    running = true
    post('Debian', 54)
    await settle()
    expect(limits.usageReading('claude')).toMatchObject({
      session: { usedPercent: 54 },
      weekly: null,
      usageMetadata: { readingAccount: { runtime: 'wsl', wslDistro: 'Debian', accountId: null } }
    })
  }
)

it.each([true, false])(
  'keeps a pending receipt across a same-target refresh (running=%s)',
  async (running) => {
    const awake = Promise.withResolvers<boolean>()
    const probes = [Promise.resolve(false), awake.promise]
    start(() => probes.shift() ?? Promise.resolve(running))
    await settle()
    post('Ubuntu', 46)
    await limits.refreshClaudeForTarget(target, true)
    awake.resolve(true)
    await settle()
    expect(limits.usageReading('claude')).toMatchObject({
      session: { usedPercent: 46 },
      usageMetadata: { readingAccount: { runtime: 'wsl', wslDistro: 'Ubuntu' } }
    })
  }
)

it('recovers from cold WSL discovery on the first receipt without using host auth', async () => {
  catalog.distro = null
  const auth = start(async () => true)
  expect((await auth.prepareForRateLimitFetch(target)).usageError).toBeTruthy()
  catalog.distro = 'Ubuntu'
  post('Ubuntu', 46)
  await settle()
  expect(limits.usageReading('claude')).toMatchObject({
    session: { usedPercent: 46 },
    usageMetadata: { readingAccount: { runtime: 'wsl', wslDistro: 'Ubuntu' } }
  })
  post('Ubuntu', 54)
  expect(limits.usageReading('claude')?.session?.usedPercent).toBe(54)
})

it.each([{ runtime: 'host' }, { runtime: 'wsl', wslDistro: 'Debian' }] as const)(
  'does not drain a pending Ubuntu receipt with $runtime auth for another target',
  async (other) => {
    const awake = Promise.withResolvers<boolean>()
    let probe = Promise.resolve(false)
    const auth = start(() => probe)
    await settle()
    const ubuntu = { ...target, wslDistro: 'Ubuntu' }
    limits.setClaudeFetchTarget(ubuntu)
    probe = awake.promise
    post('Ubuntu', 46)
    probe = Promise.resolve(true)
    limits.setClaudeAuthPreparationResolver(() => auth.prepareForRateLimitFetch(other))
    await limits.refreshClaudeForTarget(ubuntu, true)
    awake.resolve(true)
    await settle()
    expect(limits.usageReading('claude')).toMatchObject({
      session: { usedPercent: 46 },
      usageMetadata: { readingAccount: { runtime: 'wsl', wslDistro: 'Ubuntu' } }
    })
  }
)

it('ignores auth for the former default while the new distro resolves', async () => {
  const ubuntu = Promise.withResolvers<boolean>()
  const debian = Promise.withResolvers<boolean>()
  let probe = ubuntu.promise
  start(() => probe)
  await settle()
  catalog.distro = 'Debian'
  probe = debian.promise
  post('Debian', 54)
  ubuntu.resolve(true)
  await settle()
  debian.resolve(true)
  await settle()
  expect(limits.usageReading('claude')).toMatchObject({
    session: { usedPercent: 54 },
    usageMetadata: { readingAccount: { wslDistro: 'Debian' } }
  })
})

it.each([true, false])(
  'keeps usage when a refresh changes only casing after receipt auth (running=%s)',
  async (running) => {
    const refresh = Promise.withResolvers<boolean>()
    let probe = Promise.resolve(false)
    start(() => probe)
    await settle()
    limits.setClaudeFetchTarget({ ...target, wslDistro: 'ubuntu' })
    probe = Promise.resolve(running)
    post('Ubuntu', 46)
    probe = refresh.promise
    const poll = limits.refreshClaudeForTarget({ ...target, wslDistro: 'Ubuntu' }, true)
    await settle()
    refresh.resolve(true)
    await poll
    expect(limits.usageReading('claude')?.session?.usedPercent).toBe(46)
  }
)

it('retains a receipt until the default is known even if the initial lookup failed', async () => {
  catalog.distro = null
  start(async () => true)
  post('Ubuntu', 46)
  await settle()
  expect(limits.usageReading('claude')?.session).toBeNull()
  catalog.distro = 'Ubuntu'
  await limits.refreshClaudeForTarget(target, true)
  expect(limits.usageReading('claude')?.session?.usedPercent).toBe(46)
})

it('recognizes a same-session reset when a differently cased refresh drains the receipt', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime('2026-12-17T12:00:00Z')
  let running = true
  start(async () => running)
  await settle()
  const ubuntu = { ...target, wslDistro: 'ubuntu' }
  await limits.refreshClaudeForTarget(ubuntu, true)
  const report = (percent: number) =>
    limits.ingestLiveClaudeRateLimits(
      {
        sessionId: 'one',
        paneKey: 'pane',
        configDir: null,
        fiveHour: { used_percentage: percent, resets_at: '2026-12-17T13:00:00Z' },
        sevenDay: null
      },
      ubuntu
    )
  report(98)
  running = false
  await limits.refreshClaudeForTarget(ubuntu, true)
  expect(limits.usageReading('claude')?.session?.usedPercent).toBe(98)
  report(3)
  await settle()
  running = true
  await limits.refreshClaudeForTarget({ ...target, wslDistro: 'Ubuntu' }, true)
  expect(limits.usageReading('claude')?.session?.usedPercent).toBe(3)
  report(5)
  expect(limits.usageReading('claude')?.session?.usedPercent).toBe(5)
})

it.each([true, false])(
  'withdraws the former default on a failed passive lookup (OAuth=%s)',
  async (oauth) => {
    let running = true
    start(async () => running)
    await settle()
    post('Ubuntu', 88, 97)
    expect(limits.usageReading('claude')?.weekly?.usedPercent).toBe(97)
    limits.setClaudeOAuthUsageEnabledResolver(() => oauth)
    catalog.distro = 'Debian'
    running = false
    post('Debian', 35)
    await settle()
    expect(limits.usageReading('claude')).toMatchObject({ session: null, weekly: null })
    limits.setClaudeOAuthUsageEnabledResolver(() => false)
    running = true
    await limits.refreshClaudeForTarget(target, true)
    expect(limits.usageReading('claude')).toMatchObject({
      session: { usedPercent: 35 },
      weekly: null,
      usageMetadata: { readingAccount: { wslDistro: 'Debian' } }
    })
  }
)

it('does not restore stale windows when the default changes during a failed OAuth poll', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  let running = true
  const auth = start(async () => running)
  await settle()
  post('Ubuntu', 88, 97)
  expect(limits.usageReading('claude')?.weekly?.usedPercent).toBe(97)
  vi.setSystemTime(Date.now() + 10 * 60_000)
  limits.setClaudeOAuthUsageEnabledResolver(() => true)
  running = false
  let distro = 'Ubuntu'
  limits.setClaudeAuthPreparationResolver((selection) => {
    catalog.distro = distro
    distro = 'Debian'
    return auth.prepareForRateLimitFetch(selection)
  })
  const state = await limits.refreshClaudeForTarget(target, true)
  expect(state.claude).toMatchObject({ status: 'error', session: null, weekly: null })
})

it('hides the former default while the new distro is stopped and replays its receipt on wake', async () => {
  let running = true
  start(async () => running)
  await settle()
  post('Ubuntu', 88, 97)
  catalog.distro = 'Debian'
  running = false
  await limits.refreshClaudeForTarget(target, true)
  expect(limits.usageReading('claude')).toMatchObject({
    status: 'unavailable',
    session: null,
    weekly: null
  })
  post('Debian', 35)
  await settle()
  running = true
  await limits.refreshClaudeForTarget(target, true)
  expect(limits.usageReading('claude')).toMatchObject({
    session: { usedPercent: 35 },
    weekly: null,
    usageMetadata: { readingAccount: { wslDistro: 'Debian' } }
  })
})

it('withdraws live and queued usage when a default distro disappears and returns', async () => {
  let running = true
  start(async () => running)
  await settle()
  post('Ubuntu', 88, 97)
  running = false
  await limits.refreshClaudeForTarget(target, true)
  post('Ubuntu', 92, 98)
  await settle()
  expect(limits.usageReading('claude')?.weekly?.usedPercent).toBe(97)
  catalog.distro = 'Debian'
  notifyWslDiscoveryChanged()
  expect(limits.usageReading('claude')).toMatchObject({ session: null, weekly: null })
  catalog.distro = 'Ubuntu'
  notifyWslDiscoveryChanged()
  running = true
  await limits.refreshClaudeForTarget(target, true)
  expect(limits.usageReading('claude')).toMatchObject({ session: null, weekly: null })
})
