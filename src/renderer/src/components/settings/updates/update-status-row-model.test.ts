import { describe, expect, it } from 'vitest'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import { getUpdateStatusRowModel, type UpdateStatusRowContext } from './update-status-row-model'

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

  it('keeps real check and package validation failures classified as failed', () => {
    const checkError: UpdateStatus = {
      state: 'error',
      message: 'net::ERR_CONNECTION_REFUSED'
    }
    expect(getUpdateStatusRowModel(checkError, baseCtx)).toEqual({
      line: { kind: 'failed', phase: 'check' },
      action: { kind: 'retry-check', busy: false, disabled: false },
      details: 'message',
      notesVersion: null,
      secondaryCheck: null
    })

    const tamperedPackage: UpdateStatus = {
      state: 'error',
      message: 'The downloaded package no longer matches the verified release.',
      messageCode: 'linuxPackageHashMismatch',
      version: '1.4.330'
    }
    expect(getUpdateStatusRowModel(tamperedPackage, baseCtx)).toEqual({
      line: { kind: 'failed', phase: 'update' },
      action: { kind: 'retry-check', busy: false, disabled: false },
      details: 'message',
      notesVersion: null,
      secondaryCheck: null
    })
  })
})
