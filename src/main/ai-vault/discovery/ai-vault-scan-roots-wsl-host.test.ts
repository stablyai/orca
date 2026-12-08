import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WslHostStatus } from '../../../shared/remote-runtime/wsl-hosts/wsl-host-types'

const UBUNTU_HOME = '\\\\wsl.localhost\\Ubuntu\\home\\dev'
const DEBIAN_HOME = '\\\\wsl.localhost\\Debian\\home\\dev'

type Hoisted = {
  statuses: Pick<WslHostStatus, 'distro' | 'state'>[]
  hostUser: string | undefined | null
  preparedReaderHomes: string[][]
}

const hoisted = vi.hoisted((): Hoisted => ({
  statuses: [],
  hostUser: undefined,
  preparedReaderHomes: []
}))

vi.mock('../../wsl/discovery/distro-catalog', () => ({
  getCachedWslDistros: () => ['Ubuntu', 'Debian'],
  hasCachedWslDistros: () => true
}))
vi.mock('../../wsl/discovery/wsl-home-unless-stopped', () => ({
  readRunningWslHomeDirsUnlessStopped: async () => ({
    homes: [UBUNTU_HOME, DEBIAN_HOME],
    confirmed: true
  }),
  listLastKnownRunningWslHomeDirs: async () => [UBUNTU_HOME, DEBIAN_HOME]
}))
vi.mock('../../wsl/filesystem/wsl-running-path-filter', () => ({
  filterPathsToRunningWslDistrosAsync: async (paths: string[]) => paths
}))
vi.mock('../../wsl/host-lifecycle/wsl-host-service-instance', () => ({
  getWslHostService: () => ({ getStatuses: () => hoisted.statuses })
}))
vi.mock('../../wsl/orcad/wsl-orcad-host-user', () => ({
  knownWslHostLinuxUser: () => hoisted.hostUser
}))
vi.mock('../../claude-accounts/profiles/routing/claude-profile-installed-router', () => ({
  claudeProfileHistoryDirs: () => []
}))
vi.mock('../../managed-data-accounts/service', () => ({
  getManagedDataAccountService: () => ({ transcriptEnvironments: () => [] })
}))
vi.mock('../../opencode/accounts/opencode-managed-account-data-dirs', () => ({
  managedOpenCodeAccountDataDirs: () => []
}))
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => '/tmp/orca-profile'
}))
vi.mock('../scanners/opencode/reader-transport/opencode-wsl-runtime-preparation', () => ({
  prepareOpenCodeWslReaders: async (homes: string[]) => {
    hoisted.preparedReaderHomes.push([...homes])
    return []
  }
}))

import { resolveLocalAiVaultScanRoots } from './ai-vault-scan-roots'

describe('AI Vault WSL scan roots with WSL hosts (#60825)', () => {
  beforeEach(() => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
    hoisted.statuses = []
    hoisted.hostUser = undefined
    hoisted.preparedReaderHomes = []
  })
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('skips the 9P home of a distro whose WSL host is connected', async () => {
    hoisted.statuses = [{ distro: 'ubuntu', state: 'ready' }]
    const { roots, wslConfirmed } = await resolveLocalAiVaultScanRoots()
    expect(wslConfirmed).toBe(true)
    expect(roots.wslHomeDirs).toEqual([DEBIAN_HOME])
    expect(hoisted.preparedReaderHomes).toEqual([[DEBIAN_HOME]])
  })

  it('keeps scanning over 9P while the WSL host cannot serve the distro', async () => {
    for (const state of ['connecting', 'idle', 'failed', 'distro-stopped'] as const) {
      hoisted.statuses = [{ distro: 'Ubuntu', state }]
      const { roots } = await resolveLocalAiVaultScanRoots()
      expect(roots.wslHomeDirs).toEqual([UBUNTU_HOME, DEBIAN_HOME])
    }
  })

  it('keeps a home that belongs to another account than the host serves', async () => {
    hoisted.statuses = [{ distro: 'Ubuntu', state: 'ready' }]
    hoisted.hostUser = 'other'
    expect((await resolveLocalAiVaultScanRoots()).roots.wslHomeDirs).toEqual([
      UBUNTU_HOME,
      DEBIAN_HOME
    ])
    hoisted.hostUser = null
    expect((await resolveLocalAiVaultScanRoots()).roots.wslHomeDirs).toEqual([
      UBUNTU_HOME,
      DEBIAN_HOME
    ])
    hoisted.hostUser = 'dev'
    expect((await resolveLocalAiVaultScanRoots()).roots.wslHomeDirs).toEqual([DEBIAN_HOME])
  })
})
