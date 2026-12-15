import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Repo } from '../../../shared/repository/repo-types'

const gate = vi.hoisted((): { checked: string[] } => ({ checked: [] }))

vi.mock('../../wsl/filesystem/wsl-unc-access-gate', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  wslDistroForPath: (path: string) => (path.includes('wsl.localhost') ? 'Ubuntu' : null),
  // Each check is one `wsl --list --running` once the 15 s running lease has lapsed.
  blockedWslDistroForPath: async (path: string) => {
    gate.checked.push(path)
    return { distro: 'Ubuntu', state: 'stopped' }
  }
}))

import { discoverSkills } from './skill-native-discovery'

const bridgeRepo: Repo = {
  id: 'bridge',
  path: '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo',
  displayName: 'repo',
  badgeColor: '#000',
  addedAt: 0
}

let directory: string

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'orca-skill-wsl-gate-'))
  gate.checked = []
})

afterEach(async () => {
  await rm(directory, { recursive: true, force: true })
})

function scan(sourceKinds: ['home'] | ['repo']) {
  return discoverSkills({
    homeDir: join(directory, 'home'),
    cwd: join(directory, 'cwd'),
    repos: [bridgeRepo],
    sourceKinds,
    refresh: true
  })
}

describe('skill discovery with a project on a stopped WSL distro', () => {
  it('does not ask the distro gate for a home-only scan', async () => {
    await scan(['home'])
    expect(gate.checked).toEqual([])
  })

  it('still reports the project roots unavailable when repo skills are asked for', async () => {
    const result = await scan(['repo'])
    expect(gate.checked.length).toBeGreaterThan(0)
    expect(
      result.sources.some(
        (source) => source.path.includes('wsl.localhost') && source.skippedReason === 'unavailable'
      )
    ).toBe(true)
  })
})
