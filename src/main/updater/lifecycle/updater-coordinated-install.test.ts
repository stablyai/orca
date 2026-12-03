import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test, vi } from 'vitest'
import { HwWorkCoordinatedUpdate } from './hw-work-coordinated-update'
import { UpdaterSetup } from './updater-setup'

vi.mock('electron', () => ({ app: { getVersion: () => '1.4.285', isPackaged: false } }))
vi.mock(import('../releases/updater-prerelease-feed'), async (importOriginal) => ({
  ...(await importOriginal()),
  fetchNewerReleaseTagsWithReadiness: async () => ({
    state: 'ready',
    tags: ['v1.4.286', 'v1.4.285', 'v1.4.274']
  })
}))

class ManualReleaseCheck extends UpdaterSetup {
  async check(hwWork: HwWorkCoordinatedUpdate) {
    this.hwWorkUpdate = hwWork
    this.userInitiatedCheck = true
    this.activeUpdateCheckAttemptId = 1
    return this.fetchEligibleReleaseTags('1.4.285', { includePrerelease: false })
  }
}

test('aligns HW-work to the running desktop when no newer release is shared', async () => {
  const root = await mkdtemp(join(tmpdir(), 'orca-hw-release-check-'))
  const journal = join(root, 'update.json')
  let activeVersion = '1.4.274'
  try {
    const hwWork = new HwWorkCoordinatedUpdate(
      journal,
      async (operation, [deploymentId, version]) => {
        const identity = { target: 'HW-work', deploymentId, version }
        if (operation === 'supports') {
          return { ...identity, available: version !== '1.4.286' }
        }
        if (operation === 'activate') {
          activeVersion = version
        }
        return {
          ...identity,
          activeVersion,
          sha256: 'a'.repeat(64),
          staged: true,
          healthy: true,
          oldServiceExited: activeVersion === '1.4.285',
          restartBlockHeldThroughVerification: true,
          workPreserved: true
        }
      }
    )

    const result = await new ManualReleaseCheck().check(hwWork)
    expect(result).toMatchObject({ state: 'no-newer', shared: true, tags: [] })
    expect(activeVersion).toBe('1.4.285')
    await expect(readFile(journal)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
