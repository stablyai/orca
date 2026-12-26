import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const { registrations, savedHost } = vi.hoisted(() => ({
  registrations: vi.fn(),
  savedHost: vi.fn()
}))
vi.mock('../../wsl/discovery/wsl-distro-registry-id', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readWslDistroRegistrations: registrations
}))
vi.mock(
  '../../../shared/remote-runtime/host-store/runtime-environment-wsl-host-store',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    findWslHostDeployment: savedHost
  })
)
vi.mock('./wsl-move-orchestrator-start', () => ({ currentWslMoveOrchestrator: () => null }))

const { checkWslMovedDistro } = await import('./wsl-move-distro-identity')

const platform = process.platform
const newUbuntu = { id: 'new', distro: 'Ubuntu', version: 2 }
beforeEach(() => {
  Object.defineProperty(process, 'platform', { value: 'win32' })
  savedHost.mockResolvedValue({ distroId: 'new' })
  registrations.mockResolvedValue([newUbuntu])
})
afterEach(() => Object.defineProperty(process, 'platform', { value: platform }))

const check = (distroGuid?: string) =>
  checkWslMovedDistro('/unused', 'Ubuntu', { migrationId: 'm1', ...(distroGuid && { distroGuid }) })

it('tells a distro by the id of every move and of the saved host', async () => {
  expect(await check('new')).toBe('present')
  expect(await check('old')).toBe('replaced')
  savedHost.mockResolvedValue({ distroId: 'old' })
  expect(await check('new')).toBe('replaced')
  expect(await checkWslMovedDistro('/unused', 'Ubuntu', null)).toBe('replaced')
})

it('also compares the ids of earlier finished moves', async () => {
  const earlier = [{ migrationId: 'm1', distroGuid: 'old' }]
  const finished = { migrationId: 'm2', distroGuid: 'new', earlier }
  expect(await checkWslMovedDistro('/unused', 'Ubuntu', finished)).toBe('replaced')
})

it('takes the name for another distro even while the old one goes on under a new name', async () => {
  registrations.mockResolvedValue([newUbuntu, { id: 'old', distro: 'Ubuntu-old', version: 2 }])
  expect(await check('old')).toBe('replaced')
})

it('cannot tell while the registry is unreadable, unless nothing moved or there is no id to compare', async () => {
  registrations.mockResolvedValue(null)
  expect(await check('new')).toBe('unknown')
  expect(await checkWslMovedDistro('/unused', 'Ubuntu', null)).toBe('present')
  savedHost.mockResolvedValue(null)
  expect(await check()).toBe('present')
  expect(await checkWslMovedDistro('/unused', 'Ubuntu', null)).toBe('present')
})
