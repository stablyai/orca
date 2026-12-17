import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseRawManagedPolicy } from '../../../../shared/orca-profiles/orca-managed-policy'
import {
  resetManagedPolicyStateForTests,
  setManagedPolicyStateForTests
} from '../../../orca-profiles/managed-policy/managed-policy-state'
import {
  checkRemoteServerUpdater,
  configureRemoteServerUpdater,
  getRemoteServerUpdaterSnapshot,
  installRemoteServerUpdater,
  resetRemoteServerUpdaterForTests
} from './remote-server-updater'

describe('getRemoteServerUpdaterSnapshot', () => {
  // Why: shared-worker files run earlier in this module cache can leave an unavailable reason or adapter behind.
  beforeEach(resetRemoteServerUpdaterForTests)
  afterEach(() => {
    resetRemoteServerUpdaterForTests()
    resetManagedPolicyStateForTests()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it('reports a desktop host updater as unavailable when its service cannot load', async () => {
    vi.stubEnv('ORCA_APP_VERSION', '1.4.282')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const missingChunk = (): never => {
      throw new Error("Cannot find module './updater-service-BMknU-zq.js'")
    }
    configureRemoteServerUpdater(
      {
        getSnapshot: async () => missingChunk(),
        check: missingChunk,
        download: missingChunk,
        install: missingChunk
      },
      'interactive'
    )

    await expect(getRemoteServerUpdaterSnapshot('rt_live')).resolves.toEqual({
      appVersion: '1.4.282',
      runtimeId: 'rt_live',
      support: {
        installMode: 'interactive',
        automatic: false,
        reason: 'updater-unavailable'
      },
      status: { state: 'idle' }
    })
    await expect(getRemoteServerUpdaterSnapshot('rt_live')).resolves.toMatchObject({
      support: { reason: 'updater-unavailable' }
    })
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('does not block remote check or install from machine-policy update keys or invalid machine policy', async () => {
    const snapshot = {
      appVersion: '1.4.280',
      runtimeId: 'rt_1',
      support: {
        installMode: 'supervised-headless-serve' as const,
        automatic: true,
        reason: 'available' as const
      },
      status: { state: 'idle' as const }
    }
    const installResult = {
      accepted: true as const,
      fromVersion: '1.4.280',
      targetVersion: '1.4.290-rc.1',
      runtimeId: 'rt_1'
    }
    configureRemoteServerUpdater(
      {
        getSnapshot: () => snapshot,
        check: () => snapshot,
        download: () => snapshot,
        install: () => installResult
      },
      'supervised-headless-serve'
    )

    setManagedPolicyStateForTests(
      parseRawManagedPolicy(
        {
          requireSignIn: true,
          disableUpdates: true,
          updateChannel: 'stable',
          minimumVersion: '1.4.295',
          updateDelayDays: 30
        },
        'linux-etc'
      )
    )
    await expect(getRemoteServerUpdaterSnapshot('rt_1')).resolves.toEqual(snapshot)
    await expect(checkRemoteServerUpdater('rt_1', { targetTag: 'v1.4.290-rc.1' })).resolves.toEqual(
      snapshot
    )
    await expect(
      installRemoteServerUpdater('rt_1', { expectedVersion: '1.4.290-rc.1' })
    ).resolves.toEqual(installResult)

    setManagedPolicyStateForTests({
      status: 'invalid',
      source: 'linux-etc',
      error: 'malformed policy'
    })
    await expect(getRemoteServerUpdaterSnapshot('rt_1')).resolves.toEqual(snapshot)
    await expect(
      installRemoteServerUpdater('rt_1', { expectedVersion: '1.4.290-rc.1' })
    ).resolves.toEqual(installResult)
  })
})
