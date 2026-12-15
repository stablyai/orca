import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as NodeOs from 'node:os'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { homedirMock } = vi.hoisted(() => ({ homedirMock: vi.fn<() => string>() }))

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

const { syncCodexGlobalInstructionsIntoManagedHome, syncSystemCodexResourcesIntoManagedHome } =
  await import('./codex-home-paths')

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
  () => {
    const source = join(root, 'user', '.codex', 'local.config.toml')
    const linked = join(root, 'managed', 'local.config.toml')
    const own = join(root, 'managed', 'mine.config.toml')
    writeFileSync(source, 'model = "m"\n')
    mkdirSync(join(root, 'user', '.codex', 'folder.config.toml'))
    writeFileSync(own, 'model = "own"\n')
    syncSystemCodexResourcesIntoManagedHome(join(root, 'managed'))
    expect(
      lstatSync(join(root, 'managed', 'folder.config.toml'), { throwIfNoEntry: false })
    ).toBeUndefined()
    expect(lstatSync(linked).isSymbolicLink()).toBe(true)
    expect(readFileSync(linked, 'utf8')).toBe('model = "m"\n')

    rmSync(source)
    syncSystemCodexResourcesIntoManagedHome(join(root, 'managed'))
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
