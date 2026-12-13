import { beforeEach, expect, it, vi } from 'vitest'

// Fresh module state per test: the gate holds what startup read for the run.
async function gate() {
  vi.resetModules()
  return import('./wsl-host-gate')
}

beforeEach(() => {
  vi.unstubAllEnvs()
})

it('follows the WSL hosts setting, on by default', async () => {
  const { configureWslHostsGate, wslHostsOptedIn } = await gate()
  await configureWslHostsGate({ hasSavedWslHost: () => false, hasWslMoveCutover: () => false })
  expect(wslHostsOptedIn({})).toBe(true)
  expect(wslHostsOptedIn({ experimentalWslHosts: true })).toBe(true)
  expect(wslHostsOptedIn({ experimentalWslHosts: false })).toBe(false)
})

it('is off while a policy blocks, whatever the setting', async () => {
  const { configureWslHostsGate, wslHostsOptedIn } = await gate()
  await configureWslHostsGate({
    hasSavedWslHost: () => false,
    hasWslMoveCutover: () => false,
    policy: () => 'block'
  })
  expect(wslHostsOptedIn({ experimentalWslHosts: true })).toBe(false)
})

it('is off once a live policy block lands this run', async () => {
  const { configureWslHostsGate, noteWslHostsLivePolicyBlock, wslHostsOptedIn } = await gate()
  await configureWslHostsGate({ hasSavedWslHost: () => false, hasWslMoveCutover: () => false })
  noteWslHostsLivePolicyBlock()
  expect(wslHostsOptedIn({})).toBe(false)
})
