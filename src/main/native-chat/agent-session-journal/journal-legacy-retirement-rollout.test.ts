import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { acquireOrcadInstanceLock } from '../../orcad/instance-lock/orcad-instance-lock'
import { setRolloutInstallId } from '../../updater/rollout/rollout-flags'
import { isWslGuestProcess } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import { ownsOrcadProfileDirectory } from '../../orcad/instance-lock/orcad-instance-lock-hold'
import { setJournalRetirementDesktop } from './journal-legacy-retirement-desktop'
import { legacyJournalRetirementDeletes } from './journal-legacy-retirement-rollout'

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
