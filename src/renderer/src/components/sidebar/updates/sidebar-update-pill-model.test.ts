import { describe, expect, it } from 'vitest'
import type { UpdateStatus } from '#shared/updater/update-status-types'
import {
  classifyAppKind,
  deriveSidebarUpdatePillView,
  type PillState
} from './sidebar-update-pill-model'

const stateOf = (
  updateStatus: UpdateStatus,
  overrides: Partial<Omit<PillState, 'updateStatus'>> = {}
): PillState => ({
  updateStatus,
  dismissedUpdateVersion: null,
  updateUserInitiatedCycle: false,
  updateCardCollapsed: true,
  ...overrides
})

describe('sidebar-update-pill-model', () => {
  it('hides the sidebar pill for manual downloads, preparing states, and error statuses', () => {
    const cases: PillState[] = [
      stateOf({ state: 'downloading', version: '1.5.0', percent: 42 }),
      stateOf({ state: 'downloading', version: '1.5.0', percent: 42, automaticDownload: true }),
      stateOf({ state: 'downloaded', version: '1.5.0' }),
      stateOf({ state: 'downloaded', version: '1.5.0', installing: true }),
      stateOf({
        state: 'error',
        message: 'Download failed',
        version: '1.5.0',
        failurePhase: 'download',
        userInitiated: true
      }),
      stateOf({
        state: 'error',
        message: 'This build may run an older terminal service.',
        messageCode: 'daemonProtocolDowngrade',
        retryable: false,
        userInitiated: true
      }),
      stateOf({
        state: 'error',
        message: 'Your team manages Orca updates.',
        messageCode: 'teamUpdatePolicy',
        userInitiated: true
      }),
      stateOf({
        state: 'error',
        message: 'Release not ready.',
        messageCode: 'releaseNotReady',
        userInitiated: true
      })
    ]

    for (const pillState of cases) {
      expect(classifyAppKind(pillState, false)).toBeNull()
      expect(deriveSidebarUpdatePillView(pillState, { isWeb: false })).toBeNull()
    }
  })

  it('keeps manual ready recovery and install-block waiting pills when the corner card is collapsed', () => {
    const quitReady = stateOf({
      state: 'error',
      message: 'Quit Orca. Reopen after installation.',
      version: '1.5.0',
      installOnQuit: true
    })
    expect(classifyAppKind(quitReady, false)).toBe('ready-man')
    expect(deriveSidebarUpdatePillView(quitReady, { isWeb: false })).toMatchObject({
      phase: 'offer',
      appKind: 'ready-man',
      appVer: '1.5.0',
      action: null,
      canDismiss: true
    })
    // Corner card visible suppresses the sidebar pill.
    expect(classifyAppKind({ ...quitReady, updateCardCollapsed: false }, false)).toBeNull()
    // Dismissing the version hides the sidebar pill.
    expect(classifyAppKind({ ...quitReady, dismissedUpdateVersion: '1.5.0' }, false)).toBeNull()

    const linuxRecovery = stateOf({
      state: 'error',
      message: 'Quit Orca before running the system package install command.',
      recovery: {
        kind: 'linux-package-install',
        packageType: 'deb',
        reason: 'manual-install-required',
        version: '1.5.1'
      }
    })
    expect(classifyAppKind(linuxRecovery, false)).toBe('ready-man')

    const waiting = stateOf({
      state: 'error',
      message: 'Another Orca instance is running.',
      version: '1.5.2',
      retryAction: 'install',
      installBlock: { reason: 'running-instances', instances: [{ pid: 42, kind: 'window' }] }
    })
    expect(classifyAppKind(waiting, false)).toBe('wait')
    expect(classifyAppKind(waiting, true)).toBeNull()
  })
})
