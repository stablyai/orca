// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'

import { createTestStore } from '../testing/app-store-test-fixture'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('nested repository import', () => {
  it('shows why importing repositories failed without Electron’s IPC wrapper', async () => {
    vi.stubGlobal('api', {
      projectGroups: {
        importNested: vi
          .fn()
          .mockRejectedValue(
            new Error(
              "Error invoking remote method 'projectGroups:importNested': Error: ENOENT: no such file or directory"
            )
          )
      }
    })
    const toastError = vi.spyOn(toast, 'error')

    const result = await createTestStore()
      .getState()
      .importNestedRepos({
        parentPath: '/repo',
        groupName: 'Group',
        projectPaths: ['/repo/a'],
        runtimeEnvironmentId: null,
        mode: 'project'
      })

    expect(result).toBeNull()
    expect(toastError).toHaveBeenCalledWith(expect.any(String), {
      description: 'ENOENT: no such file or directory'
    })
  })
})
