import { expect, it, vi } from 'vitest'

const { MESSAGE, environment, client } = vi.hoisted(() => {
  const message = "A file or folder named 'things.md' already exists in this location"
  return {
    MESSAGE: message,
    environment: { id: 'env-1' },
    client: {
      connectionEpoch: 1,
      call: vi.fn(async () => ({
        id: 'rename',
        ok: false,
        error: { code: 'file_write_refused', message }
      }))
    }
  }
})

vi.mock('../../runtime/client/web-runtime-session', () => ({
  webRuntimeState: { activeClient: client },
  getClientForEnvironment: () => client,
  requireActiveEnvironment: () => environment,
  requireActiveEnvironmentOrNull: () => environment,
  runtimeCallQueuePool: { enqueue: (_id: string, _method: string, run: () => unknown) => run() },
  updateEnvironmentFromResponse: () => {}
}))

import { createWebFileMutationMethods } from './web-file-mutation-methods'
import { captureWebFileMutationSession } from './web-filesystem-api'

it('reports a host refusal of a rename the way the desktop rename does', async () => {
  const { rename } = createWebFileMutationMethods({
    captureSession: () => ({
      ...captureWebFileMutationSession(),
      resolveFilePath: async (path) => ({
        worktree: { id: 'repo::/srv/app' },
        relativePath: path.slice('/srv/app/'.length)
      }),
      assertMutationSupported: async () => []
    })
  })

  await expect(
    rename({ oldPath: '/srv/app/notes.md', newPath: '/srv/app/things.md' })
  ).resolves.toEqual({ ok: false, message: MESSAGE })
})
