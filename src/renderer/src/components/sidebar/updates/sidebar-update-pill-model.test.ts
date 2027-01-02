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
})
