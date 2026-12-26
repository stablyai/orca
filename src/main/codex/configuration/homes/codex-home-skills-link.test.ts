import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as NodeFs from 'node:fs'
import type * as NodeOs from 'node:os'
import { lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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

it('keeps a skills folder holding anything besides .system, including OS junk', () => {
  const customized = managedHomeWithSkills('customized', ['.system', 'account-only-skill'])
  const finderTouched = managedHomeWithSkills('finder-touched', ['.system'])
  writeFileSync(join(finderTouched, 'skills', '.DS_Store'), '')

  syncSystemCodexResourcesIntoManagedHome(customized)
  syncSystemCodexResourcesIntoManagedHome(finderTouched)

  expect(lstatSync(join(customized, 'skills')).isSymbolicLink()).toBe(false)
  expect(readdirSync(join(customized, 'skills')).sort()).toEqual(['.system', 'account-only-skill'])
  expect(lstatSync(join(finderTouched, 'skills')).isSymbolicLink()).toBe(false)
  expect(readdirSync(join(finderTouched, 'skills')).sort()).toEqual(['.DS_Store', '.system'])
})
