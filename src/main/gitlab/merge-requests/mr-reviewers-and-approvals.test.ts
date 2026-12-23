import { expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ glab: vi.fn() }))

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: mocks.glab
}))

import { fetchMRApprovalState } from './mr-reviewers-and-approvals'

it('reports an optional rule as approved only once someone approved it', async () => {
  // GitLab sends approved: true for every rule that needs nobody.
  const rule = (id: number, approvals_required: number, approved_by: { id: number }[]) => ({
    id,
    name: `Rule ${id}`,
    approvals_required,
    approved: true,
    approved_by
  })
  mocks.glab.mockImplementation(async (args: string[]) => ({
    stdout: JSON.stringify(
      args.at(-1)?.endsWith('/approval_state')
        ? { rules: [rule(1, 0, []), rule(2, 0, [{ id: 7 }]), rule(3, 1, [{ id: 7 }])] }
        : { approved: true, approvals_required: 0, approvals_left: 0, approved_by: [] }
    ),
    stderr: ''
  }))

  const state = await fetchMRApprovalState(
    '/repo',
    { host: 'gitlab.com', path: 'group/project' },
    7
  )

  expect(state?.rules.map(({ approved }) => approved)).toEqual([false, true, true])
})
