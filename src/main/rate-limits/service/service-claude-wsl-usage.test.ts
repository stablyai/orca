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

it.each([46, 85])(
  'isolates Debian from a previous Ubuntu session at %i percent',
  async (percent) => {
    let running = true
    start(async () => running)
    await settle()
    post('Ubuntu', percent, 87)
    expect(limits.usageReading('claude')?.weekly?.usedPercent).toBe(87)
    running = false
    await limits.refreshClaudeForTarget(target, true)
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
