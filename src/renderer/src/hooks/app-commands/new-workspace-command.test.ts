import { expect, it } from 'vitest'
import { worktreeOwnerIdentity } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { resolveSelectedChildWorktreeParent } from './new-workspace-command'

it('keeps the selected execution owner when a runtime and direct SSH share a checkout', () => {
  const ssh = makeWorktree({ id: 'repo::/srv/test', repoId: 'repo', hostId: 'ssh:box' })
  const runtime = { ...ssh, runtimeOwnerEnvironmentId: 'hub' }
  const owner = worktreeOwnerIdentity(runtime)
  const resolve = resolveSelectedChildWorktreeParent

  expect(resolve([ssh, runtime], owner)).toBe(runtime)
  expect(resolve([runtime, ssh], worktreeOwnerIdentity(ssh))).toBe(ssh)
  expect(resolve([ssh], owner)).toBeNull()
  expect(resolve([runtime, { ...runtime }], owner)).toBeNull()
})
