import { expect, it, vi } from 'vitest'
import { createRuntimeGitLabApi } from './runtime-gitlab-api'

const link = {
  repoPath: '/srv/a',
  host: 'gitlab.com',
  path: 'group/a',
  iid: 1,
  type: 'mr'
} as const

it('asks a server that would record the visit nothing for a link preview, but still opens links', async () => {
  const call = vi.fn(async () => null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: both lookups answer null here.
  const transport = { call: call as never, supportsCapability: async () => false }
  const gitlab = createRuntimeGitLabApi(transport)
  await expect(gitlab.workItemByPath({ ...link, preview: true })).resolves.toBeNull()
  expect(call).not.toHaveBeenCalled()
  await gitlab.workItemByPath(link)
  expect(call).toHaveBeenCalledOnce()
})
