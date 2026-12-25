import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { acquireOrcadInstanceLock } from '../../../orcad/instance-lock/orcad-instance-lock'
import {
  loadCachedRolloutConfig,
  recordRolloutPayload,
  resetRolloutConfigForTests,
  setRolloutInstallId
} from '../../../updater/rollout/rollout-flags'
import { isWslGuestProcess } from '../../../wsl/filesystem/wsl-guest-windows-drive-path'
import { ownsOrcadProfileDirectory } from '../../../orcad/instance-lock/orcad-instance-lock-hold'
import { setJournalRetirementDesktop } from './journal-legacy-retirement-desktop'
import { legacyJournalRetirementDeletes } from './journal-legacy-retirement-rollout'

const userData = vi.hoisted(() => ({ dir: '/nonexistent' }))
vi.mock('../../../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: () => userData.dir
}))

it('requires the windowed desktop owning this exact profile even in an admitted cohort', async () => {
  const root = mkdtempSync(join(tmpdir(), 'journal-admission-'))
  const lock = acquireOrcadInstanceLock(root, { role: 'desktop' })
  const config = { 'legacy-journal-delete': { state: 'on', percent: 100 } } as const
  vi.spyOn(getAppEnvironment(), 'getVersion').mockReturnValue('1.4.300')
  setRolloutInstallId('fixture')
  try {
    const admitted = () => legacyJournalRetirementDeletes(root, config)
    expect(admitted()).toBe(false)
    await setJournalRetirementDesktop(lock, true, true)
    expect(admitted()).toBe(false)
    await setJournalRetirementDesktop(lock, false, false)
    expect(admitted()).toBe(false)
    await setJournalRetirementDesktop(lock, true, false)
    expect(admitted()).toBe(!isWslGuestProcess())
    expect(legacyJournalRetirementDeletes(join(root, 'nested'), config)).toBe(false)
    expect(ownsOrcadProfileDirectory(root, lock)).toBe(true)
    expect(ownsOrcadProfileDirectory(join(root, 'nested'), lock)).toBe(false)
    if (process.platform === 'linux') {
      vi.stubEnv('WSL_INTEROP', '/run/WSL/fixture')
      const checking = setJournalRetirementDesktop(lock, true, false)
      expect(admitted()).toBe(false)
      await checking
      expect(admitted()).toBe(false)
    }
    lock.release()
    expect(ownsOrcadProfileDirectory(root, lock)).toBe(false)
  } finally {
    vi.unstubAllEnvs()
    await setJournalRetirementDesktop(lock, false, false)
    lock.release()
    rmSync(root, { recursive: true, force: true })
    setRolloutInstallId(null)
    vi.restoreAllMocks()
  }
})

it.skipIf(isWslGuestProcess())(
  'deletes only on an admission this process received, never on a saved one',
  async () => {
    const root = mkdtempSync(join(tmpdir(), 'journal-admission-'))
    userData.dir = root
    const lock = acquireOrcadInstanceLock(root, { role: 'desktop' })
    vi.spyOn(getAppEnvironment(), 'getVersion').mockReturnValue('1.4.300')
    setRolloutInstallId('fixture')
    const deletes = () => legacyJournalRetirementDeletes(root)
    const admission = { 'legacy-journal-delete': { state: 'on', percent: 100 } }
    const receive = (flags: Record<string, unknown>) =>
      recordRolloutPayload({ rollout: { version: 1, flags } })
    try {
      resetRolloutConfigForTests()
      writeFileSync(join(root, 'rollout-flags.json'), JSON.stringify(admission))
      await setJournalRetirementDesktop(lock, true, false)
      await loadCachedRolloutConfig()
      // Offline since: the server may have revoked this.
      expect(deletes()).toBe(false)
      // A revocation in a form this build can't read must not fall back to the saved admission.
      await receive({ 'legacy-journal-delete': { state: 'paused' } })
      expect(deletes()).toBe(false)
      await receive(admission)
      expect(deletes()).toBe(true)
      await receive({})
      expect(deletes()).toBe(false)
    } finally {
      await setJournalRetirementDesktop(lock, false, false)
      lock.release()
      resetRolloutConfigForTests()
      setRolloutInstallId(null)
      userData.dir = '/nonexistent'
      rmSync(root, { recursive: true, force: true })
      vi.restoreAllMocks()
    }
  }
)
