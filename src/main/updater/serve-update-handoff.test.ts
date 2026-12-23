import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  SERVE_APPIMAGE_RELAUNCH_ENV,
  SERVE_UPDATE_HANDOFF_PATH_ENV,
  getServeUpdateHandoffPath,
  parseServeUpdateHandoffState
} from '../../shared/remote-runtime/serve-supervisor/serve-update-handoff'

const { appMock, getCanonicalUserDataPathMock } = vi.hoisted(() => ({
  appMock: { getVersion: vi.fn(() => '1.0.51'), quit: vi.fn() },
  getCanonicalUserDataPathMock: vi.fn()
}))

vi.mock('electron', () => ({ app: appMock }))
vi.mock('../persistence/loading-store/user-data-path', () => ({
  getCanonicalUserDataPath: getCanonicalUserDataPathMock
}))

describe('serve update handoff', () => {
  let root: string

  beforeEach(() => {
    vi.resetModules()
    appMock.getVersion.mockReturnValue('1.0.51')
    appMock.quit.mockReset()
    root = mkdtempSync(join(tmpdir(), 'orca-serve-handoff-'))
    getCanonicalUserDataPathMock.mockReturnValue(root)
    process.env[SERVE_UPDATE_HANDOFF_PATH_ENV] = getServeUpdateHandoffPath(root)
  })

  afterEach(() => {
    delete process.env[SERVE_UPDATE_HANDOFF_PATH_ENV]
    rmSync(root, { recursive: true, force: true })
  })

  it.runIf(process.platform === 'darwin')(
    'persists install intent and a later deterministic failure for the serving pid',
    async () => {
      const {
        failServeUpdateHandoff,
        getServeUpdateHandoffFailure,
        hasServeUpdateSupervisor,
        requestServeUpdateHandoff
      } = await import('./serve-update-handoff')

      expect(hasServeUpdateSupervisor()).toBe(true)
      expect(requestServeUpdateHandoff('1.0.61')).toBe(true)
      expect(readState(root)).toEqual({
        schemaVersion: 1,
        phase: 'install-requested',
        fromVersion: '1.0.51',
        targetVersion: '1.0.61',
        servingPid: process.pid
      })

      failServeUpdateHandoff('native updater rejected the request')

      expect(readState(root)).toEqual({
        schemaVersion: 1,
        phase: 'failed',
        fromVersion: '1.0.51',
        targetVersion: '1.0.61',
        servingPid: process.pid,
        reason: 'native updater rejected the request'
      })
      expect(getServeUpdateHandoffFailure()).toEqual({
        reason: 'native updater rejected the request',
        targetVersion: '1.0.61'
      })

      appMock.getVersion.mockReturnValue('1.0.61')
      expect(getServeUpdateHandoffFailure()).toBeNull()
      expect(existsSync(getServeUpdateHandoffPath(root))).toBe(false)
    }
  )

  it('rejects a handoff path outside the canonical user-data directory', async () => {
    process.env[SERVE_UPDATE_HANDOFF_PATH_ENV] = join(root, '..', 'untrusted.json')
    const { hasServeUpdateSupervisor, requestServeUpdateHandoff } =
      await import('./serve-update-handoff')

    expect(hasServeUpdateSupervisor()).toBe(false)
    expect(requestServeUpdateHandoff('1.0.61')).toBe(false)
  })

  it.runIf(process.platform === 'linux').each([
    { relaunch: '/opt/apps/Orca.AppImage', appImage: '/opt/apps/Orca.AppImage', supervised: true },
    { relaunch: '', appImage: '/opt/apps/Orca.AppImage', supervised: false },
    // The updater would replace a file the supervisor does not watch.
    { relaunch: '/opt/apps/Orca.AppImage', appImage: '/home/me/Orca.AppImage', supervised: false },
    { relaunch: '/opt/apps/Orca.AppImage', appImage: undefined, supervised: false }
  ])(
    'treats a Linux serve as supervised only when the updater replaces the watched AppImage (%o)',
    async ({ relaunch, appImage, supervised }) => {
      vi.stubEnv(SERVE_APPIMAGE_RELAUNCH_ENV, relaunch)
      vi.stubEnv('APPIMAGE', appImage)
      const { hasServeUpdateSupervisor } = await import('./serve-update-handoff')

      expect(hasServeUpdateSupervisor()).toBe(supervised)
      expect(process.env[SERVE_APPIMAGE_RELAUNCH_ENV]).toBeUndefined()
      vi.unstubAllEnvs()
    }
  )

  it.runIf(process.platform === 'darwin')(
    'accepts a handoff path through an alias of the same user-data directory',
    async () => {
      const alias = join(root, 'profile-alias')
      symlinkSync(root, alias, 'dir')
      process.env[SERVE_UPDATE_HANDOFF_PATH_ENV] = getServeUpdateHandoffPath(alias)
      const { hasServeUpdateSupervisor, requestServeUpdateHandoff } =
        await import('./serve-update-handoff')

      expect(hasServeUpdateSupervisor()).toBe(true)
      expect(requestServeUpdateHandoff('1.0.61')).toBe(true)
      expect(readState(root)?.phase).toBe('install-requested')
    }
  )

  it.runIf(process.platform === 'darwin')(
    "accepts the service's other casing of the same profile directory (#34382)",
    async (context) => {
      const profile = join(root, 'Orca')
      mkdirSync(profile)
      // Case-sensitive volumes have no second spelling to accept.
      if (!existsSync(join(root, 'orca'))) {
        context.skip()
      }
      getCanonicalUserDataPathMock.mockReturnValue(profile)
      process.env[SERVE_UPDATE_HANDOFF_PATH_ENV] = getServeUpdateHandoffPath(join(root, 'orca'))
      const { hasServeUpdateSupervisor, requestServeUpdateHandoff } =
        await import('./serve-update-handoff')

      expect(hasServeUpdateSupervisor()).toBe(true)
      expect(requestServeUpdateHandoff('1.0.61')).toBe(true)
      expect(readState(profile)?.phase).toBe('install-requested')
    }
  )
})

function readState(root: string) {
  return parseServeUpdateHandoffState(
    JSON.parse(readFileSync(getServeUpdateHandoffPath(root), 'utf8'))
  )
}
