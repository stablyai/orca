// Switch-off windows must never subscribe to or apply layout frames; main's frame stream is off by default.

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LAYOUT_OWNER_ENV,
  LAYOUT_OWNER_GLOBAL,
  LAYOUT_OWNER_RESOLVED_ENV,
  type LayoutOwnerStartupScope
} from '../../../../../shared/workspace-layout/layout-owner-startup'

const originalOwnerEnv = process.env[LAYOUT_OWNER_ENV]
const originalResolvedEnv = process.env[LAYOUT_OWNER_RESOLVED_ENV]
const startupScope: LayoutOwnerStartupScope = globalThis
const originalGlobalOwner = startupScope[LAYOUT_OWNER_GLOBAL]

function restoreLayoutOwnerEnv(): void {
  if (originalOwnerEnv === undefined) {
    delete process.env[LAYOUT_OWNER_ENV]
  } else {
    process.env[LAYOUT_OWNER_ENV] = originalOwnerEnv
  }
  if (originalResolvedEnv === undefined) {
    delete process.env[LAYOUT_OWNER_RESOLVED_ENV]
  } else {
    process.env[LAYOUT_OWNER_RESOLVED_ENV] = originalResolvedEnv
  }
  if (originalGlobalOwner === undefined) {
    delete startupScope[LAYOUT_OWNER_GLOBAL]
  } else {
    startupScope[LAYOUT_OWNER_GLOBAL] = originalGlobalOwner
  }
}

async function loadReconcileWithOwner(owner: 'window' | 'main') {
  vi.resetModules()
  delete startupScope[LAYOUT_OWNER_GLOBAL]
  process.env[LAYOUT_OWNER_RESOLVED_ENV] = owner
  process.env[LAYOUT_OWNER_ENV] = owner

  const showStartupLayoutFrames = vi.fn()
  const showServerLayoutFrames = vi.fn()
  const followSleepingRecordsInLayoutOwner = vi.fn()

  vi.doMock('./workspace-layout-frame-sync', () => ({ showStartupLayoutFrames }))
  vi.doMock('../server/server-layout-frames', () => ({ showServerLayoutFrames }))
  vi.doMock('../sleep-records/sleeping-records-to-layout-owner', () => ({
    followSleepingRecordsInLayoutOwner
  }))

  const { reconcileHydratedWorkspaceTabModels } =
    await import('../../../app-shell/startup/reconcile-hydrated-workspace-tab-models')
  return {
    reconcileHydratedWorkspaceTabModels,
    showStartupLayoutFrames,
    showServerLayoutFrames,
    followSleepingRecordsInLayoutOwner
  }
}

describe('switch-off window frame applier gate', () => {
  afterEach(() => {
    vi.doUnmock('./workspace-layout-frame-sync')
    vi.doUnmock('../server/server-layout-frames')
    vi.doUnmock('../sleep-records/sleeping-records-to-layout-owner')
    vi.resetModules()
    restoreLayoutOwnerEnv()
  })

  it('never starts local or server layout frame streams when the layout-owner switch is off', async () => {
    const {
      reconcileHydratedWorkspaceTabModels,
      showStartupLayoutFrames,
      showServerLayoutFrames,
      followSleepingRecordsInLayoutOwner
    } = await loadReconcileWithOwner('window')

    const reconcileWorktreeTabModels = vi.fn()
    const hydrated = reconcileHydratedWorkspaceTabModels(
      { tabsByWorktree: { 'repo-1::/w1': [] } },
      reconcileWorktreeTabModels
    )

    expect(hydrated).toEqual(['repo-1::/w1'])
    expect(reconcileWorktreeTabModels).toHaveBeenCalledWith(['repo-1::/w1'])
    expect(showStartupLayoutFrames).not.toHaveBeenCalled()
    expect(showServerLayoutFrames).not.toHaveBeenCalled()
    expect(followSleepingRecordsInLayoutOwner).not.toHaveBeenCalled()
  })

  it('starts local and server layout frame streams when the layout-owner switch is on', async () => {
    const {
      reconcileHydratedWorkspaceTabModels,
      showStartupLayoutFrames,
      showServerLayoutFrames,
      followSleepingRecordsInLayoutOwner
    } = await loadReconcileWithOwner('main')

    reconcileHydratedWorkspaceTabModels({ tabsByWorktree: { 'repo-1::/w1': [] } }, vi.fn())

    expect(showStartupLayoutFrames).toHaveBeenCalledTimes(1)
    expect(showServerLayoutFrames).toHaveBeenCalledTimes(1)
    expect(followSleepingRecordsInLayoutOwner).toHaveBeenCalledTimes(1)
  })
})
