import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type * as NodeOs from 'node:os'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { homedirMock, failingRemovalPath } = vi.hoisted(() => ({
  homedirMock: vi.fn<() => string>(),
  failingRemovalPath: { current: '' }
}))

vi.mock('node:fs', async () => {
  const actual = await vi.importActual<typeof NodeFs>('node:fs')
  return {
    ...actual,
    rmSync: (...args: Parameters<typeof actual.rmSync>) => {
      if (args[0] === failingRemovalPath.current) {
        throw Object.assign(new Error('resource busy or locked'), { code: 'EBUSY' })
      }
      actual.rmSync(...args)
    }
  }
})

vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof NodeOs>('node:os')
  return { ...actual, homedir: homedirMock }
})

const { syncSystemCodexResourcesIntoManagedHome } = await import('./codex-home-paths')

let root: string

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'orca-codex-skills-link-'))
  homedirMock.mockReturnValue(join(root, 'user'))
  mkdirSync(join(root, 'user', '.codex', 'skills', 'my-skill'), { recursive: true })
})

afterEach(() => {
  failingRemovalPath.current = ''
  vi.restoreAllMocks()
  rmSync(root, { recursive: true, force: true })
})

function managedHomeWithSkills(name: string, entries: string[]): string {
  const home = join(root, name)
  for (const entry of entries) {
    mkdirSync(join(home, 'skills', entry), { recursive: true })
  }
  writeFileSync(join(home, 'skills', '.system', '.codex-system-skills.marker'), 'fingerprint')
  return home
}

it("links the user's skills over the skills/.system folder codex login created", async () => {
  const loggedIn = managedHomeWithSkills('logged-in', ['.system'])

  await syncSystemCodexResourcesIntoManagedHome(loggedIn)

  expect(lstatSync(join(loggedIn, 'skills')).isSymbolicLink()).toBe(true)
  expect(realpathSync(join(loggedIn, 'skills'))).toBe(
    realpathSync(join(root, 'user', '.codex', 'skills'))
  )
})

it('keeps a skills folder holding anything besides .system, including OS junk', async () => {
  const customized = managedHomeWithSkills('customized', ['.system', 'account-only-skill'])
  const finderTouched = managedHomeWithSkills('finder-touched', ['.system'])
  writeFileSync(join(finderTouched, 'skills', '.DS_Store'), '')

  await syncSystemCodexResourcesIntoManagedHome(customized)
  await syncSystemCodexResourcesIntoManagedHome(finderTouched)

  expect(lstatSync(join(customized, 'skills')).isSymbolicLink()).toBe(false)
  expect(readdirSync(join(customized, 'skills')).sort()).toEqual(['.system', 'account-only-skill'])
  expect(lstatSync(join(finderTouched, 'skills')).isSymbolicLink()).toBe(false)
  expect(readdirSync(join(finderTouched, 'skills')).sort()).toEqual(['.DS_Store', '.system'])
})

it('replaces a skills link to another folder without touching its target, but keeps a real folder with a linked .system', async () => {
  const elsewhere = managedHomeWithSkills('elsewhere', ['.system'])
  const linkedHome = join(root, 'linked-home')
  mkdirSync(linkedHome)
  symlinkSync(join(elsewhere, 'skills'), join(linkedHome, 'skills'), 'junction')
  const linkedSystem = join(root, 'linked-system')
  mkdirSync(join(linkedSystem, 'skills'), { recursive: true })
  symlinkSync(
    join(elsewhere, 'skills', '.system'),
    join(linkedSystem, 'skills', '.system'),
    'junction'
  )

  await syncSystemCodexResourcesIntoManagedHome(linkedHome)
  await syncSystemCodexResourcesIntoManagedHome(linkedSystem)

  expect(realpathSync(join(linkedHome, 'skills'))).toBe(
    realpathSync(join(root, 'user', '.codex', 'skills'))
  )
  expect(lstatSync(join(linkedSystem, 'skills')).isSymbolicLink()).toBe(false)
  expect(readlinkSync(join(linkedSystem, 'skills', '.system'))).toContain('elsewhere')
  expect(readdirSync(join(elsewhere, 'skills', '.system'))).toEqual(['.codex-system-skills.marker'])
})

it('keeps the skills/.system folder and still launches when removing it fails', async () => {
  const locked = managedHomeWithSkills('locked', ['.system'])
  failingRemovalPath.current = join(locked, 'skills')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

  await expect(syncSystemCodexResourcesIntoManagedHome(locked)).resolves.toBeUndefined()

  expect(lstatSync(join(locked, 'skills')).isSymbolicLink()).toBe(false)
  expect(readdirSync(join(locked, 'skills', '.system'))).toEqual(['.codex-system-skills.marker'])
  expect(warn).toHaveBeenCalledWith(
    '[codex-home] Failed to replace Codex system skills folder:',
    join(locked, 'skills'),
    expect.any(Error)
  )
})
