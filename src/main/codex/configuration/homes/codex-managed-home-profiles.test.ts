import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as NodeOs from 'node:os'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

const { syncCodexGlobalInstructionsIntoManagedHome } = await import('./codex-home-paths')

const { publishProfileCopy, isMirroredProfile } =
  await import('./codex-managed-home-resource-copy-marker')
const { copiedCodexProfileSource, listCodexProfileNames, syncManagedCodexProfiles } =
  await import('./codex-managed-home-profiles')

let root: string
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-codex-profile-sync-'))
  homedirMock.mockReturnValue(join(root, 'user'))
  mkdirSync(join(root, 'user', '.codex'), { recursive: true })
  mkdirSync(join(root, 'managed'), { recursive: true })
})
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
})

// A managed home without the user's profile runs `codex --profile` on the default provider.
it.skipIf(process.platform === 'win32')(
  'links a profile from ~/.codex, removes the link with its source, and keeps a profile the user made',
  async () => {
    const source = join(root, 'user', '.codex', 'local.config.toml')
    const linked = join(root, 'managed', 'local.config.toml')
    const own = join(root, 'managed', 'mine.config.toml')
    writeFileSync(source, 'model = "m"\n')
    mkdirSync(join(root, 'user', '.codex', 'folder.config.toml'))
    writeFileSync(own, 'model = "own"\n')
    await syncManagedCodexProfiles(join(root, 'managed'))
    expect(
      lstatSync(join(root, 'managed', 'folder.config.toml'), { throwIfNoEntry: false })
    ).toBeUndefined()
    expect(lstatSync(linked).isSymbolicLink()).toBe(true)
    expect(readFileSync(linked, 'utf8')).toBe('model = "m"\n')

    rmSync(source)
    await syncManagedCodexProfiles(join(root, 'managed'))
    expect(lstatSync(linked, { throwIfNoEntry: false })).toBeUndefined()
    expect(readFileSync(own, 'utf8')).toBe('model = "own"\n')
  }
)

it('rolls back a fresh copy if the ownership marker cannot be created', () => {
  const systemHomePath = join(root, 'user', '.codex')
  const managedHomePath = join(root, 'managed')
  writeFileSync(join(systemHomePath, 'AGENTS.md'), 'instructions')
  writeFileSync(join(managedHomePath, '.orca-resource-copies'), 'occupied')
  syncCodexGlobalInstructionsIntoManagedHome({ systemHomePath, managedHomePath })
  expect(lstatSync(join(managedHomePath, 'AGENTS.md'), { throwIfNoEntry: false })).toBeUndefined()
})

it.skipIf(process.platform === 'win32')(
  'publishes a symlinked profile with its ownership and leaves a replacement alone',
  async () => {
    const name = 'work.config.toml'
    const source = join(root, 'user', '.codex', name)
    const target = join(root, 'managed', name)
    const real = join(root, 'real')
    writeFileSync(real, 'model = "local"')
    symlinkSync(real, source)
    await publishProfileCopy(source, target)
    expect(await copiedCodexProfileSource(target)).toBe(source)
    expect(await isMirroredProfile(target)).toBe(true)
    writeFileSync(real, 'model = "new"')
    await expect(copiedCodexProfileSource(target)).rejects.toThrow(/stale/)
    const managed = join(root, 'managed')
    await Promise.all([syncManagedCodexProfiles(managed), syncManagedCodexProfiles(managed)])
    expect(readFileSync(target, 'utf8')).toBe('model = "new"')
    rmSync(target)
    await publishProfileCopy(source, target)
    rmSync(target)
    writeFileSync(target, 'mine')
    rmSync(source)
    await syncManagedCodexProfiles(join(root, 'managed'))
    expect(readFileSync(target, 'utf8')).toBe('mine')
  }
)

it('lists the same profiles before and after account preparation without modifying the home', async () => {
  const system = join(root, 'user', '.codex')
  const home = join(root, 'managed')
  for (const name of ['shared', 'blocked', 'shadowed', 'retired']) {
    writeFileSync(join(system, `${name}.config.toml`), 'model="system"')
  }
  writeFileSync(join(home, 'own.config.toml'), 'model="own"')
  writeFileSync(join(home, 'shadowed.config.toml'), 'model="account"')
  mkdirSync(join(home, 'blocked.config.toml'))
  const retired = join(system, 'retired.config.toml')
  await publishProfileCopy(retired, join(home, 'retired.config.toml'))
  rmSync(retired)
  const expected = ['own', 'shadowed', 'shared']
  expect(await listCodexProfileNames(home)).toEqual(expected)
  expect(lstatSync(join(home, 'shared.config.toml'), { throwIfNoEntry: false })).toBeUndefined()
  await syncManagedCodexProfiles(home)
  expect(await listCodexProfileNames(home)).toEqual(expected)
  expect(readFileSync(join(home, 'shadowed.config.toml'), 'utf8')).toBe('model="account"')
  expect(await listCodexProfileNames(system)).toEqual(['blocked', 'shadowed', 'shared'])
})
