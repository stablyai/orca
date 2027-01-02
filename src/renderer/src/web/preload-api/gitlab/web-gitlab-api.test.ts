import { beforeEach, expect, it, vi } from 'vitest'

const { callEnvironmentEnvelope } = vi.hoisted(() => ({ callEnvironmentEnvelope: vi.fn() }))

vi.mock('../../runtime/client/web-runtime-calls', () => ({
  assertEnvironmentPairing: vi.fn(),
  callEnvironmentEnvelope,
  callRuntimeResult: vi.fn(),
  getRemoteRuntimeStatus: vi.fn()
}))
vi.mock('../../runtime/client/web-runtime-session', () => ({
  requireActiveEnvironment: () => ({ id: 'env-1', createdAt: 7 })
}))

import { createGitLabApi } from './web-gitlab-api'

function approveOn(capabilities: string[]) {
  callEnvironmentEnvelope.mockImplementation(async (_environment: string, method: string) => ({
    ok: true,
    result: method === 'status.get' ? { runtimeId: 'runtime-1', capabilities } : { ok: true }
  }))
  return createGitLabApi().updateMR({
    repoPath: '/r',
    repoId: 'repo-1',
    iid: 7,
    updates: { approval: 'approve' }
  })
}

function approvalWrites() {
  return callEnvironmentEnvelope.mock.calls.filter(([, method]) => method === 'gitlab.updateMR')
}

beforeEach(() => {
  callEnvironmentEnvelope.mockReset()
})

// An older server drops the approval field and still reports success.
it('never sends an approval to a server without the approval capability', async () => {
  await expect(approveOn([])).resolves.toEqual({
    ok: false,
    error:
      'Approving a merge request requires a newer Orca server. Update the server and try again.'
  })
  expect(approvalWrites()).toEqual([])
})

it('pins an approval to the server that proved it supports approvals', async () => {
  await expect(approveOn(['gitlab.updateMR.approvalAtHead.v1'])).resolves.toEqual({ ok: true })
  expect(approvalWrites().map((call) => call.slice(4))).toEqual([[7, 'runtime-1']])
})
