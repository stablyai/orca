import { describe, expect, it } from 'vitest'
import type { Translate } from '@/i18n/use-translate'
import { classifyVmBuildFailure, isAccountGate } from './vm-build-failure'
import { vmBuildFailureCopy } from './vm-build-failure-copy'

const t: Translate = (_key, fallback) => fallback

describe('a multi-repo Cloud create refused for want of GitHub', () => {
  it('is a gate that started nothing, explained for a project with several repositories', () => {
    const failure = classifyVmBuildFailure({
      entry: {
        phase: 'provisioning-vm',
        errorCode: 'cloudMultiRepoGithubNotConnected',
        provisioningLog: 'Orca Cloud: github_not_connected',
        environmentCheck: undefined
      },
      error: 'failed',
      cloud: true
    })
    expect(failure?.kind).toBe('githubNotConnectedMultiRepo')
    expect(isAccountGate(failure)).toBe(true)
    if (!failure) {
      throw new Error('expected a failure')
    }
    expect(
      vmBuildFailureCopy(failure, { cloud: true, canManageBilling: true, repoName: 'shop' }, t)
        .title
    ).toBe('Connect GitHub to use a project with several repositories')
  })
})
