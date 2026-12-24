import { expect, it, vi } from 'vitest'
import type * as RepoAccess from './gitlab-repo-access'
import type { Store } from '../../persistence/loading-store/store'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

const addMRComment = vi.fn(async () => ({ ok: true as const }))

vi.mock('../../gitlab/merge-requests/merge-request-review-mutations', () => ({
  addMRComment: (...args: unknown[]) => addMRComment(...args),
  addMRInlineComment: vi.fn(),
  resolveMRDiscussion: vi.fn(),
  updateMRReviewers: vi.fn()
}))
vi.mock('../../gitlab/merge-requests/merge-request-state-mutations', () => ({
  closeMR: vi.fn(),
  mergeMR: vi.fn(),
  reopenMR: vi.fn()
}))
vi.mock('../../gitlab/merge-requests/merge-request-update', () => ({
  updateMR: vi.fn()
}))
vi.mock('./gitlab-repo-access', async (importOriginal) => ({
  ...(await importOriginal<typeof RepoAccess>()),
  assertRegisteredRepo: () => ({ id: 'repo-a', path: '/repo', issueSourcePreference: 'auto' }),
  repoConnectionId: () => undefined,
  localGitOptionArgs: () => []
}))

import { registerGitLabMergeRequestMutationHandlers } from './gitlab-merge-request-mutation-handlers'

function mrMutationHandler(channel: string): (event: unknown, args: unknown) => Promise<unknown> {
  const handlers = new Map<string, (event: unknown, args: unknown) => Promise<unknown>>()
  const ipc = {
    handle: (name: string, handler: (event: unknown, args: unknown) => Promise<unknown>) =>
      handlers.set(name, handler)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the mocked access reads nothing from the store.
  registerGitLabMergeRequestMutationHandlers({} as Store, ipc as unknown as IpcHandleRegistrar)
  return handlers.get(channel)!
}

it('forwards args.projectRef in gitlab:addMRComment', async () => {
  const projectRef = { host: 'gitlab.com', path: 'group/other-repo' }
  await mrMutationHandler('gitlab:addMRComment')(null, {
    repoPath: '/repo',
    iid: 7,
    body: 'Looks good',
    projectRef
  })

  expect(addMRComment).toHaveBeenCalledWith('/repo', 7, 'Looks good', 'auto', undefined, projectRef)
})
