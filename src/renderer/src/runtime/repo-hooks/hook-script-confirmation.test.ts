import { describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import { approvalWithoutPrompt, isDesktopHookRepoTrusted } from './hook-script-confirmation'
import { hashOrcaHookScript } from './orca-hook-trust'

function stateWith(kind: 'git' | 'folder', trust: AppState['trustedOrcaHooks']): AppState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the trust check reads only repos, projectGroups and trustedOrcaHooks.
  return {
    repos: [{ id: 'r1', path: '/projects/shared', displayName: 'shared', kind }],
    projectGroups: [],
    trustedOrcaHooks: trust
  } as unknown as AppState
}

const setupApproved = { r1: { setup: { contentHash: 'h', approvedAt: 1 } } }

describe('isDesktopHookRepoTrusted', () => {
  it('a setup approval does not approve a folder archive', () => {
    expect(
      isDesktopHookRepoTrusted(stateWith('folder', setupApproved), 'r1', 'workspace', 'archive')
    ).toBe(false)
    expect(
      isDesktopHookRepoTrusted(stateWith('git', setupApproved), 'r1', 'workspace', 'archive')
    ).toBe(true)
    const all = { r1: { ...setupApproved.r1, all: { approvedAt: 1 } } }
    expect(isDesktopHookRepoTrusted(stateWith('folder', all), 'r1', 'workspace', 'archive')).toBe(
      true
    )
  })

  it('a folder archive approval without prompt requires matching archive content or Always trust', async () => {
    const setupOnly = await approvalWithoutPrompt(
      stateWith('folder', setupApproved),
      'r1',
      'archive',
      'echo archived'
    )
    expect(setupOnly.approval).toBeUndefined()

    const contentHash = await hashOrcaHookScript('echo archived')
    const state = stateWith('folder', {
      r1: { ...setupApproved.r1, archive: { contentHash, approvedAt: 1 } }
    })
    await expect(
      approvalWithoutPrompt(state, 'r1', 'archive', 'echo archived')
    ).resolves.toMatchObject({
      approval: { decision: 'run', approvedContentHash: contentHash }
    })
    const changed = await approvalWithoutPrompt(state, 'r1', 'archive', 'echo changed')
    expect(changed.approval).toBeUndefined()
  })
})
