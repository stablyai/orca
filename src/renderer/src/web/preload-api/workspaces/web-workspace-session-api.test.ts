// @vitest-environment happy-dom

import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import type * as WebRuntimeSession from '../../runtime/client/web-runtime-session'

vi.mock('../../runtime/client/web-runtime-session', async (importOriginal) => ({
  ...(await importOriginal<typeof WebRuntimeSession>()),
  requireActiveEnvironmentOrNull: () => ({ id: 'web-env-1' })
}))

import { createWebWorkspaceSessionApi } from './web-workspace-session-api'

afterEach(() => {
  window.localStorage.clear()
})

it('reopens the active workspace after a reload while a paired server is active', async () => {
  const session = createWebWorkspaceSessionApi().session!
  await session.set({
    ...getDefaultWorkspaceSession(),
    activeRepoId: 'repo-1',
    activeWorktreeId: 'repo-1::/srv/repo'
  })

  const reloaded = await session.get()

  expect(reloaded.activeRepoId).toBe('repo-1')
  expect(reloaded.activeWorktreeId).toBe('repo-1::/srv/repo')
})
