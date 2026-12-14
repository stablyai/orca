// @vitest-environment happy-dom

import { afterEach, expect, it } from 'vitest'
import { getDefaultWorkspaceSession } from '../../../../../shared/orca-profiles/constants'
import { createWebWorkspaceSessionApi } from './web-workspace-session-api'

afterEach(() => {
  window.localStorage.clear()
})

it('applies keyed session patches and returns an acknowledgement status', async () => {
  const api = createWebWorkspaceSessionApi().session!
  await api.set({
    ...getDefaultWorkspaceSession(),
    lastVisitedAtByWorktreeId: { worktree: 1 }
  })

  await expect(
    api.patchEntries?.({
      fields: {},
      entries: {
        lastVisitedAtByWorktreeId: { set: { worktree: 2 }, remove: [] }
      }
    })
  ).resolves.toEqual({ status: 'applied' })
  await expect(api.get()).resolves.toMatchObject({
    lastVisitedAtByWorktreeId: { worktree: 2 }
  })
})
