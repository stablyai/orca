import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it } from 'vitest'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import {
  codexPermissionRequiresAcquisition,
  codexTurnPermission,
  prepareCodexTurnPermission
} from './codex-structured-turn-permission'

it('repairs observable Auto roots without overriding an unobservable native sandbox', async () => {
  const cwd = join(tmpdir(), 'orca-storage-permission')
  const storageFolders = [join(cwd, 'scratch'), join(cwd, 'temporary')]
  const permissions: NonNullable<CodexSession['permissions']> = {
    acquiredMode: 'auto',
    launchSandboxIntact: true,
    cwd,
    storageFolders,
    acquiredSandbox: {
      type: 'workspaceWrite',
      writableRoots: [],
      networkAccess: false,
      excludeTmpdirEnvVar: true,
      excludeSlashTmp: true
    }
  }
  const connection = {
    request: async (method: string) =>
      method === 'config/read'
        ? {
            config: {
              sandbox_workspace_write: {
                writable_roots: [cwd],
                network_access: false,
                exclude_tmpdir_env_var: true,
                exclude_slash_tmp: true
              }
            }
          }
        : { requirements: null }
  }
  const session = { permissions, connection }
  expect(codexPermissionRequiresAcquisition(session, 'auto')).toBe(false)
  await prepareCodexTurnPermission(session, 'auto')
  if (process.platform !== 'win32') {
    expect(codexTurnPermission(session, 'auto').sandboxPolicy).toEqual({
      type: 'workspaceWrite',
      writableRoots: [cwd, ...storageFolders],
      networkAccess: false,
      excludeTmpdirEnvVar: true,
      excludeSlashTmp: true
    })
  }
  permissions.acquiredSandbox = undefined
  permissions.preparedAuto = undefined
  expect(codexPermissionRequiresAcquisition(session, 'auto')).toBe(false)
  expect(codexTurnPermission(session, 'auto').sandboxPolicy).toBeUndefined()
})
