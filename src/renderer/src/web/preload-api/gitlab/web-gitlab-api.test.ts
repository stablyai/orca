import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GITLAB_MR_APPROVAL_UPDATE_REQUIRED_MESSAGE } from '../../../../../shared/source-control/runtime/source-control-runtime-capabilities'

const { callRuntimeResult, getRemoteRuntimeStatus } = vi.hoisted(() => ({
  callRuntimeResult: vi.fn(),
  getRemoteRuntimeStatus: vi.fn()
}))

vi.mock('../../runtime/client/web-runtime-calls', () => ({
  assertEnvironmentPairing: vi.fn(),
  callEnvironmentEnvelope: vi.fn(),
  callRuntimeResult,
  getRemoteRuntimeStatus
}))

import { createGitLabApi } from './web-gitlab-api'

describe('web GitLab API routing', () => {
  beforeEach(() => {
    callRuntimeResult.mockReset().mockResolvedValue(null)
    getRemoteRuntimeStatus.mockReset()
  })

  it('refuses approval when the runtime lacks the approval capability', async () => {
    getRemoteRuntimeStatus.mockResolvedValue({ capabilities: [] })
    await expect(
      createGitLabApi().updateMR({
        repoPath: '/r',
        repoId: 'repo-1',
        iid: 7,
        updates: { approval: 'approve' }
      })
    ).resolves.toEqual({ ok: false, error: GITLAB_MR_APPROVAL_UPDATE_REQUIRED_MESSAGE })
    expect(callRuntimeResult).not.toHaveBeenCalled()
  })
})
