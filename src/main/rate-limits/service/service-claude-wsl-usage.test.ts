import { afterEach, expect, it, vi } from 'vitest'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { getDefaultSettings } from '../../../shared/orca-profiles/constants'
import { ClaudeRuntimeAuthService } from '../../claude-accounts/runtime-auth-service'
import {
  installClaudeObservedConfigDirs,
  installClaudeProfileRouter,
  installClaudeWslProfileRouter
} from '../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { RateLimitService } from './rate-limit-service'

const catalog = vi.hoisted((): { distro: string | null } => ({ distro: 'Ubuntu' }))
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
  const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const auth = new ClaudeRuntimeAuthService({ getSettings: () => settings }, running)
  platform.mockRestore()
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
    let probe = Promise.resolve(false)
    start(() => probe)
    await settle()
    probe = awake.promise
    post('Ubuntu', 46)
    probe = Promise.resolve(running)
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
