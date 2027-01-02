import { describe, expect, it } from 'vitest'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import { getAutoRestartAfterUpdateUnavailableNote } from './automatic-updates-copy'
import { getUpdateStatusRowModel, type UpdateStatusRowContext } from './update-status-row-model'
import { isAutoRestartAfterUpdateSettingVisible } from './updates-search'

const baseCtx: UpdateStatusRowContext = {
  showManualRestart: false,
  retainedVersion: null,
  canSkipDelay: true,
  now: 0
}

describe('getUpdateStatusRowModel', () => {
  it('maps a downloaded Linux package recovery payload to ready instead of check failed', () => {
    const debManual: UpdateStatus = {
      state: 'error',
      message: 'Quit Orca before running the system package install command.',
      messageCode: 'linuxPackageManualInstall',
      recovery: {
        kind: 'linux-package-install',
        packageType: 'deb',
        reason: 'manual-install-required',
        version: '1.4.330'
      }
    }
    expect(getUpdateStatusRowModel(debManual, baseCtx)).toEqual({
      line: { kind: 'ready', version: '1.4.330' },
      action: { kind: 'check', busy: false, disabled: false },
      details: 'message',
      notesVersion: '1.4.330',
      secondaryCheck: null
    })

    const rpmManual: UpdateStatus = {
      ...debManual,
      recovery: {
        kind: 'linux-package-install',
        packageType: 'rpm',
        reason: 'manual-install-required',
        version: '1.4.330'
      }
    }
    expect(
      getUpdateStatusRowModel(rpmManual, {
        ...baseCtx,
        retainedVersion: '1.4.330',
        updatesDisabledByTeam: true
      })
    ).toEqual({
      line: { kind: 'ready', version: '1.4.330' },
      action: { kind: 'check', busy: false, disabled: true },
      details: 'message',
      notesVersion: '1.4.330',
      secondaryCheck: null
    })

    const olderHostRecovery: UpdateStatus = {
      state: 'error',
      source: 'local',
      message: 'Package install failed.',
      recovery: {
        kind: 'linux-package-install',
        packageType: 'deb',
        reason: 'package-install-failed',
        version: '1.4.330'
      }
    }
    expect(getUpdateStatusRowModel(olderHostRecovery, baseCtx)).toEqual({
      line: { kind: 'ready', version: '1.4.330' },
      action: { kind: 'check', busy: false, disabled: false },
      details: 'message',
      notesVersion: null,
      secondaryCheck: null
    })
  })
})

describe('isAutoRestartAfterUpdateSettingVisible', () => {
  it('aligns search visibility with team disableUpdates + minimumVersion against installed appVersion', () => {
    const autoSettings: { automaticUpdateMode: 'auto' } = { automaticUpdateMode: 'auto' }
    const policy = { disableUpdates: true, minimumVersion: '1.0.0' }
    expect(isAutoRestartAfterUpdateSettingVisible(autoSettings, policy, '1.0.0')).toBe(false)
    expect(isAutoRestartAfterUpdateSettingVisible(autoSettings, policy, '1.2.0')).toBe(false)
    expect(isAutoRestartAfterUpdateSettingVisible(autoSettings, policy, '0.9.0')).toBe(true)
    expect(
      isAutoRestartAfterUpdateSettingVisible({ automaticUpdateMode: 'notify' }, policy, '0.9.0')
    ).toBe(false)
  })

  it('explains unavailable installations for Windows Program Files and unsupported Linux packages', () => {
    expect(getAutoRestartAfterUpdateUnavailableNote({ supported: true })).toBeNull()
    expect(
      getAutoRestartAfterUpdateUnavailableNote({
        supported: false,
        reason: 'windows-program-files'
      })
    ).toContain('Program Files')
    expect(
      getAutoRestartAfterUpdateUnavailableNote({
        supported: false,
        reason: 'unsupported-linux-package'
      })
    ).toContain('Linux package')
  })
})
