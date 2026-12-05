import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import * as appEnvironment from '../../shared/app-lifecycle/app-environment'
import { applyManagedDataAccountEnvironment } from './launch-environment'

it.skipIf(process.platform !== 'win32')(
  'refuses a wrapped command before consuming a missing managed account ID',
  () => {
    const root = mkdtempSync(join(tmpdir(), 'orca-managed-launch-'))
    const app = vi.spyOn(appEnvironment, 'getAppEnvironment').mockReturnValue({
      getPath: () => root,
      getAppPath: () => root,
      getVersion: () => 'test',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    const missingId = '550e8400-e29b-41d4-a716-446655440000'
    const environment = { ORCA_DATA_ACCOUNT_ID: missingId }
    try {
      expect(() =>
        applyManagedDataAccountEnvironment(environment, {
          launchCommand: 'cmd.exe /c devin'
        })
      ).toThrow('Managed account not found.')
      expect(environment.ORCA_DATA_ACCOUNT_ID).toBe(missingId)
    } finally {
      app.mockRestore()
      rmSync(root, { recursive: true, force: true })
    }
  }
)
