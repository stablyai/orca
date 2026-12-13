// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { prepareEphemeralVmWorkspaceTarget } from './ephemeral-vm-workspace-target'

const originalApi = window.api

describe('prepareEphemeralVmWorkspaceTarget IPC errors', () => {
  afterEach(() => {
    window.api = originalApi
  })

  it('drops the IPC invoke wrapper from a rejected project setup', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub only supplies the fields the flow calls.
    window.api = {
      ...originalApi,
      ephemeralVm: {
        ...originalApi?.ephemeralVm,
        provision: vi.fn(async () => ({
          ok: true as const,
          connectionType: 'ssh' as const,
          runtime: { id: 'runtime-1', recipeResult: { schemaVersion: 1 } },
          sshTargetId: 'ssh-1',
          stderr: '',
          warnings: []
        })),
        cleanup: vi.fn(async () => undefined)
      }
    } as unknown as typeof window.api

    const result = await prepareEphemeralVmWorkspaceTarget({
      repoId: 'repo-1',
      recipeId: 'sandbox',
      projectId: 'project-1',
      workspaceName: 'feature',
      setupExistingFolder: () =>
        Promise.reject(
          new Error(
            "Error invoking remote method 'projects:setupExistingFolder': Error: EACCES: permission denied, scandir '/root'"
          )
        )
    })

    expect(result).toEqual({
      ok: false,
      error: "EACCES: permission denied, scandir '/root'",
      stderr: ''
    })
  })
})
