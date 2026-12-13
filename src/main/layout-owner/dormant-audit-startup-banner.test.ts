import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createMainEntryPostBanner } from '../../../config/build-plugins/main-entry-post-banner'
import { MAIN_BUILD_ENTRY_POINTS } from '../../../config/build-plugins/main-build-entry-points'
import {
  LAYOUT_OWNER_FLAG_DIR_KEY,
  LAYOUT_OWNER_FLAG_FILE_NAME,
  LAYOUT_OWNER_RESOLVED_ENV
} from '../../shared/workspace-layout/layout-owner-startup'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../shared/workspace-layout/layout-owner-switch'
import { warnIfLayoutOwnerFlagMoved } from './desktop-layout-owner-flag'
import { settleServerLayoutOwnerEnv } from './host-layout-owner'

describe.runIf(!ORCA_LAYOUT_OWNER_IS_MAIN)(
  'switch-off parity: startup banner, flag read, and env mutation',
  () => {
    it('shipped desktop entry banner does not touch electron, read layout-owner-mode, or mutate process.env before preflight', () => {
      expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)
      const banner = createMainEntryPostBanner(
        { fileName: 'index.js', moduleIds: [MAIN_BUILD_ENTRY_POINTS.index] },
        () => ''
      )

      const fsReads: string[] = []
      let electronRequired = false
      let getUserDataCalls = 0
      const env: Record<string, string | undefined> = {}
      const fakeGlobal: Record<string, unknown> = {}

      const fakeRequire = (id: string): unknown => {
        if (id === 'node:path') {
          return path
        }
        if (id === 'electron') {
          electronRequired = true
          return {
            app: {
              isPackaged: true,
              getPath: () => {
                getUserDataCalls += 1
                return '/fake-user-data'
              },
              getName: () => 'Orca'
            }
          }
        }
        if (id === 'node:fs') {
          return {
            readFileSync: (filePath: string) => {
              fsReads.push(filePath)
              throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
            }
          }
        }
        throw new Error(`unexpected require: ${id}`)
      }

      const fakeProcess = {
        env,
        argv: ['/Applications/Orca.app/Contents/MacOS/Orca'],
        platform: 'darwin',
        pid: 12345,
        on: () => {},
        once: () => {},
        off: () => {}
      }

      new Function('require', 'process', 'globalThis', 'console', banner)(
        fakeRequire,
        fakeProcess,
        fakeGlobal,
        { warn: () => {} }
      )

      expect(electronRequired).toBe(false)
      expect(getUserDataCalls).toBe(0)
      expect(fsReads).toEqual([])
      expect(fakeGlobal[LAYOUT_OWNER_FLAG_DIR_KEY]).toBeUndefined()
      expect(env[LAYOUT_OWNER_RESOLVED_ENV]).toBeUndefined()
    })

    it('shipped orcad settleServerLayoutOwnerEnv does not mutate process.env when buildEnabled is false', () => {
      expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)
      const env: Record<string, string | undefined> = { ORCA_LAYOUT_OWNER: 'window' }
      settleServerLayoutOwnerEnv(env, false)
      expect(env[LAYOUT_OWNER_RESOLVED_ENV]).toBeUndefined()
      expect(env.ORCA_LAYOUT_OWNER).toBe('window')
    })

    it('shipped warnIfLayoutOwnerFlagMoved does not read layout-owner-mode on a switch-off build', async () => {
      expect(ORCA_LAYOUT_OWNER_IS_MAIN).toBe(false)
      const fsp = await import('node:fs/promises')
      const dir = mkdtempSync(path.join(tmpdir(), 'dormant-audit-flag-'))
      const scope: Record<string, unknown> = globalThis
      const prevFlagDir = scope[LAYOUT_OWNER_FLAG_DIR_KEY]
      const readFileSpy = vi.spyOn(fsp, 'readFile')
      try {
        writeFileSync(path.join(dir, LAYOUT_OWNER_FLAG_FILE_NAME), 'main\n', 'utf8')
        scope[LAYOUT_OWNER_FLAG_DIR_KEY] = path.join(dir, 'other')
        await warnIfLayoutOwnerFlagMoved(dir)
        expect(readFileSpy).not.toHaveBeenCalled()
      } finally {
        readFileSpy.mockRestore()
        if (prevFlagDir === undefined) {
          delete scope[LAYOUT_OWNER_FLAG_DIR_KEY]
        } else {
          scope[LAYOUT_OWNER_FLAG_DIR_KEY] = prevFlagDir
        }
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }
)
