import { expect, it } from 'vitest'
import {
  defaultWsl,
  email,
  host,
  setupWslUsage as setup,
  ubuntu,
  vaultStates
} from './service-antigravity-wsl-empty-vault.test-fixture'

it.each(vaultStates)('retries a switched WSL login with the %s vault', async (vault) => {
  const fixture = await setup(vault)
  fixture.controls.onUsage = () => {
    fixture.controls.login = 'bob'
  }
  const { antigravity } = await fixture.service.refreshAntigravity()
  expect.soft(fixture.published).toEqual([70])
  expect.soft(fixture.usage).toHaveBeenCalledTimes(2)
  expect(antigravity).toMatchObject({
    weekly: { usedPercent: 70 },
    usageMetadata: { account: { id: null, email: email('bob') } }
  })
  const samples = fixture.identity.mock.calls.map(([, login]) => login)
  expect(samples).toEqual(['alice', 'bob', 'bob', 'bob'])
  expect(fixture.vaultWrite).not.toHaveBeenCalled()
})

it('drops the retry if the WSL login switches again', async () => {
  const { service, controls, identity, usage, published } = await setup('empty')
  controls.onUsage = () => {
    controls.login = controls.login === 'alice' ? 'bob' : 'alice'
  }
  const { antigravity } = await service.refreshAntigravity()
  expect(antigravity).toMatchObject({ status: 'error', weekly: null })
  expect(published).toEqual([])
  expect(usage).toHaveBeenCalledTimes(2)
  expect(identity).toHaveBeenCalledTimes(4)
})

it.each(vaultStates)(
  'settles, then recovers, when the WSL login cannot be verified with the %s vault',
  async (vault) => {
    const { service, identity, usage, published } = await setup(vault)
    const readable = identity.getMockImplementation()!
    identity.mockImplementation(() => {
      throw new Error('identity timeout')
    })
    for (let poll = 1; poll <= 2; poll++) {
      const { antigravity } = await service.refreshAntigravity()
      expect(antigravity).toMatchObject({
        status: 'error',
        weekly: null,
        usageMetadata: { authProvenance: 'wsl:ubuntu' }
      })
      expect(usage).toHaveBeenCalledTimes(2 * poll)
    }
    expect(published).toEqual([])

    identity.mockImplementation(readable)
    const { antigravity } = await service.refreshAntigravity()
    expect(antigravity).toMatchObject({ status: 'ok', weekly: { usedPercent: 20 }, error: null })
  }
)

it('stamps a default-distro reading after a same-subject token refresh', async () => {
  const { service, controls, identity, usage } = await setup('empty', defaultWsl)
  controls.onUsage = () => {
    controls.generation++
  }
  const { antigravity } = await service.refreshAntigravity()
  expect(antigravity).toMatchObject({
    weekly: { usedPercent: 20 },
    usageMetadata: { authProvenance: 'wsl:ubuntu:email:alice@example.test' }
  })
  expect(identity.mock.calls.map(([distro]) => distro)).toEqual(['Ubuntu', 'Ubuntu'])
  expect(usage).toHaveBeenCalledTimes(1)
})

it('cancels when the default distro changes before usage', async () => {
  const { service, fetch, guest, identity, resolveDefault } = await setup('empty', defaultWsl)
  resolveDefault.mockResolvedValueOnce('Ubuntu').mockResolvedValueOnce('Debian')
  await service.refreshAntigravity()
  expect(await fetch.mock.results[0]?.value).toMatchObject({
    error: 'Antigravity usage refresh was cancelled.'
  })
  expect(guest).toHaveBeenCalledTimes(2)
  expect(identity).not.toHaveBeenCalled()
})

it.each(['stop', 'supersede'])('cancels while sampling the login on %s', async (action) => {
  const { service, controls, fetch, usage, identity } = await setup('empty')
  controls.onIdentity = () => {
    if (action === 'stop') {
      service.stop()
    } else {
      service.setAntigravityFetchTarget(host)
    }
  }
  await service.refreshAntigravity()
  const result = await fetch.mock.results[0]?.value
  expect(result?.error).toBe('Antigravity usage refresh was cancelled.')
  expect(identity).toHaveBeenCalledTimes(1)
  expect(usage).not.toHaveBeenCalled()
})

it.each(vaultStates)('drops a switch in secondary WSL with the %s vault', async (vault) => {
  const { service, controls, identity, usage } = await setup(vault, host)
  controls.onUsage = () => {
    controls.login = 'bob'
  }
  expect(await service.readAntigravityUsageForTarget(ubuntu)).toEqual({
    reading: null,
    accounts: [],
    switched: true
  })
  expect(identity.mock.calls.map(([, login]) => login)).toEqual(['alice', 'bob'])
  expect(usage).toHaveBeenCalledTimes(1)
})

const scenarios = [
  ['disabled', 'empty', 0, 0, 0],
  ['stopped', 'missing', 0, 0, 0],
  ['stopped', 'empty', 0, 1, 1],
  ['signed-out', 'empty', 1, 1, 1],
  ['signed-out', 'missing', 1, 0, 0],
  ['agy-missing', 'empty', 2, 1, 1],
  ['agy-missing', 'missing', 2, 0, 0],
  ['agy-unsupported', 'empty', 2, 1, 1],
  ['agy-unsupported', 'missing', 2, 0, 0],
  ['active', 'empty', 5, 2, 2],
  ['active', 'missing', 5, 2, 0]
] as const

it.each(scenarios)(
  'bounds WSL operations for %s with the %s vault at 1 and 10 polls',
  async (name, vault, guestPerPoll, readsPerPoll, decryptsPerPoll) => {
    const fixture = await setup(vault)
    const { service, controls } = fixture
    if (name === 'disabled') {
      service.setProviderUsagePolicyResolver(() => 'disabled')
    }
    controls.running = name !== 'stopped'
    controls.signedIn = name !== 'signed-out'
    controls.version =
      name === 'agy-missing' ? '' : name === 'agy-unsupported' ? '1.0.0' : controls.version
    for (let n = 1; n <= 10; n++) {
      await service.refreshAntigravity({ allowDisabled: false })
      if (n !== 1 && n !== 10) {
        continue
      }
      expect(fixture.stat).toHaveBeenCalledTimes(name === 'disabled' ? 0 : (1 + readsPerPoll) * n)
      expect(fixture.vaultRead).toHaveBeenCalledTimes(readsPerPoll * n)
      expect(fixture.decrypt).toHaveBeenCalledTimes(decryptsPerPoll * n)
      expect(fixture.guest).toHaveBeenCalledTimes(guestPerPoll * n)
      expect(fixture.identity).toHaveBeenCalledTimes(name === 'active' ? 2 * n : 0)
      expect(fixture.usage).toHaveBeenCalledTimes(name === 'active' ? n : 0)
      expect(fixture.hostCredentials).not.toHaveBeenCalled()
      expect(fixture.vaultWrite).not.toHaveBeenCalled()
    }
  }
)
