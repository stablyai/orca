import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OrcaProfileSummary } from '../../../../shared/orca-profiles/orca-profiles'
import { getOrcaProfileListState } from '../../../orca-profiles/profile-index-store'
import { structuredAgentProfileDefaultEnv } from './structured-agent-profile-default-env'

vi.mock('../../../orca-profiles/profile-index-store', () => ({ getOrcaProfileListState: vi.fn() }))

const homes: string[] = []

/** A home directory that has these OMP profiles (`<home>/.omp/profiles/<name>`). */
function homeWithOmpProfiles(...names: string[]): string {
  const home = mkdtempSync(join(tmpdir(), 'orca-omp-home-'))
  homes.push(home)
  for (const name of names) {
    mkdirSync(join(home, '.omp', 'profiles', name, 'agent'), { recursive: true })
  }
  return home
}

function activeOrcaProfile(name: string): void {
  const profile: OrcaProfileSummary = {
    id: 'p1',
    name,
    avatar: { kind: 'initials', initials: 'X', color: 'neutral' },
    kind: 'local',
    createdAt: 0,
    updatedAt: 0,
    lastOpenedAt: 0
  }
  vi.mocked(getOrcaProfileListState).mockReturnValue({ activeProfileId: 'p1', profiles: [profile] })
}

beforeEach(() => {
  vi.mocked(getOrcaProfileListState).mockReset()
})

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { recursive: true, force: true })
  }
})

describe('structuredAgentProfileDefaultEnv', () => {
  it('names the OMP profile an Orca profile shares its name with', () => {
    activeOrcaProfile('ntmtst')
    const homeDir = homeWithOmpProfiles('ntmtst', 'work')

    expect(structuredAgentProfileDefaultEnv('omp', { homeDir, env: {} })).toEqual({
      OMP_PROFILE: 'ntmtst'
    })
  })

  it('matches on the slug, so capitalization and spacing in the Orca name do not matter', () => {
    activeOrcaProfile('  NTMTST ')
    const homeDir = homeWithOmpProfiles('ntmtst')

    expect(structuredAgentProfileDefaultEnv('omp', { homeDir, env: {} })).toEqual({
      OMP_PROFILE: 'ntmtst'
    })
  })

  it('never names an OMP profile that does not exist: "Personal" must not become a fresh `personal`', () => {
    activeOrcaProfile('Personal')
    const homeDir = homeWithOmpProfiles('ntmtst', 'work', 'dvision')

    expect(structuredAgentProfileDefaultEnv('omp', { homeDir, env: {} })).toEqual({})
  })

  it('injects nothing for OMP\u2019s own default profile or a name with no usable slug', () => {
    const homeDir = homeWithOmpProfiles('ntmtst')

    activeOrcaProfile('Default')
    expect(structuredAgentProfileDefaultEnv('omp', { homeDir, env: {} })).toEqual({})

    activeOrcaProfile('!!!')
    expect(structuredAgentProfileDefaultEnv('omp', { homeDir, env: {} })).toEqual({})
  })

  it('looks for the profile under PI_CONFIG_DIR when OMP is relocated', () => {
    activeOrcaProfile('work')
    const homeDir = mkdtempSync(join(tmpdir(), 'orca-omp-home-'))
    homes.push(homeDir)
    mkdirSync(join(homeDir, '.omp-alt', 'profiles', 'work'), { recursive: true })

    expect(structuredAgentProfileDefaultEnv('omp', { homeDir, env: {} })).toEqual({})
    expect(
      structuredAgentProfileDefaultEnv('omp', { homeDir, env: { PI_CONFIG_DIR: '.omp-alt' } })
    ).toEqual({ OMP_PROFILE: 'work' })
  })

  it('leaves every other agent alone', () => {
    activeOrcaProfile('work')
    const homeDir = homeWithOmpProfiles('work')

    expect(structuredAgentProfileDefaultEnv('claude', { homeDir, env: {} })).toEqual({})
  })
})
