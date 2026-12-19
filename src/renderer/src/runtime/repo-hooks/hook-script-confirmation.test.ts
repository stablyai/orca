import { describe, expect, it, vi } from 'vitest'
import { confirmWorkspaceSetupDecision } from '../../lib/workspace/creation/setup/workspace-setup-trust'
import type { AppState } from '@/store/types'
import { confirmScriptContent, isDesktopHookRepoTrusted } from './hook-script-confirmation'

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
})

describe('desktop setup trust', () => {
  it('requires inspection even when another hook has been approved', () => {
    const state = stateWith('folder', { r1: { archive: setupApproved.r1.setup } })
    expect(isDesktopHookRepoTrusted(state, 'r1', 'workspace', 'setup')).toBe(false)
  })

  it('pins an exact previous setup approval instead of authorizing later changes', async () => {
    const hash = 'd1c14b5d0a82d735762af44c27b4d28cccd066c56c44226696e267023cde858c'
    const state = stateWith('git', {
      r1: { setup: { ...setupApproved.r1.setup, previousContentHashes: [hash] } }
    })
    expect(isDesktopHookRepoTrusted(state, 'r1', 'automation', 'setup')).toBe(false)
    expect(await confirmScriptContent(state, 'r1', 'setup', 'echo fixture')).toEqual({
      decision: 'run',
      approvedContentHash: hash,
      approvedContentHashes: ['h', hash]
    })
  })
})

it('leaves failed local inspection to committed host trust without forwarding renderer approvals', async () => {
  vi.stubGlobal('window', { api: { hooks: { check: async () => ({ status: 'error' }) } } })
  try {
    const inspect = (state: AppState) =>
      confirmWorkspaceSetupDecision(state, 'r1', 'run', 'local', () => false)
    expect(await inspect(stateWith('git', setupApproved))).toEqual({ setupDecision: 'run' })
    const unrelated = { r1: { archive: setupApproved.r1.setup } }
    expect(await inspect(stateWith('folder', unrelated))).toEqual({ setupDecision: 'skip' })
  } finally {
    vi.unstubAllGlobals()
  }
})
