import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  configureRemoteServerUpdater,
  getRemoteServerUpdaterSnapshot
} from './remote-server-updater'

describe('getRemoteServerUpdaterSnapshot', () => {
  afterEach(() => {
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
})
