import { confirmCreatedWorktreeSetupContent } from './ensure-hooks-confirmed'
import { makeAutomation } from '../../components/automations/automations-page-fixtures'
import { useAppStore } from '@/store/index'
import { confirmAutomationSaveSetup } from '../../components/automations/authoring/automation-setup-review'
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

  it('recognizes an exact previous setup approval as revocable project trust', async () => {
    const hash = 'd1c14b5d0a82d735762af44c27b4d28cccd066c56c44226696e267023cde858c'
    const state = stateWith('git', {
      r1: { setup: { ...setupApproved.r1.setup, previousContentHashes: [hash] } }
    })
    expect(isDesktopHookRepoTrusted(state, 'r1', 'automation', 'setup')).toBe(false)
    expect(await confirmScriptContent(state, 'r1', 'setup', 'echo fixture')).toEqual({
      decision: 'run',
      approvedContentHash: hash,
      projectSetupApproved: true,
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

it('does not turn revocable desktop approval into a permanent automation pin', async () => {
  const contentHash = 'd1c14b5d0a82d735762af44c27b4d28cccd066c56c44226696e267023cde858c'
  const state = stateWith('git', { r1: { setup: { contentHash, approvedAt: 1 } } })
  const snapshot = vi.spyOn(useAppStore, 'getState').mockReturnValue(state)
  vi.stubGlobal('window', {
    api: {
      hooks: {
        check: async () => ({
          status: 'ok',
          hasHooks: true,
          hooks: { scripts: { setup: 'echo fixture' } }
        })
      }
    }
  })
  try {
    const result = await confirmAutomationSaveSetup(
      { local: { editingRowKey: null, targetEdited: true }, list: { visibleRows: [] } },
      {
        prompt: true,
        repoId: 'r1',
        hostId: 'local',
        baseBranch: 'main',
        setupDecision: 'run',
        automation: null
      }
    )
    expect(result.trust?.approvedContentHash).toBe(contentHash)
    expect(result.setupTrustHash).toBeUndefined()
    const edited = await confirmAutomationSaveSetup(
      { local: { editingRowKey: 'a-1', targetEdited: false }, list: { visibleRows: [] } },
      {
        prompt: true,
        repoId: 'r1',
        hostId: 'local',
        baseBranch: 'changed',
        setupDecision: 'run',
        automation: makeAutomation({
          projectId: 'r1',
          setupDecision: 'run',
          setupTrustHash: 'original'
        })
      }
    )
    expect(edited.setupTrustHash).toBe('original')
    expect(await confirmWorkspaceSetupDecision(state, 'r1', 'run', 'local', () => false)).toEqual({
      setupDecision: 'run'
    })
  } finally {
    snapshot.mockRestore()
    vi.unstubAllGlobals()
  }
})

it('limits Run once to the displayed setup even with older project approvals', async () => {
  const state = stateWith('git', setupApproved)
  state.openModal = (_modal, data) => {
    if (typeof data?.onResolve === 'function') {
      data.onResolve('run')
    }
  }
  expect(await confirmScriptContent(state, 'r1', 'setup', 'echo fixture')).toEqual({
    decision: 'run',
    approvedContentHash: 'd1c14b5d0a82d735762af44c27b4d28cccd066c56c44226696e267023cde858c'
  })
})

it('defers a saved local setup to the host without forwarding consent and honors a decline despite stale renderer trust', async () => {
  const state = stateWith('git', setupApproved)
  expect(
    await confirmWorkspaceSetupDecision(state, 'r1', 'run', 'local', () => false, undefined, {
      kind: 'base'
    })
  ).toEqual({ setupDecision: 'run', reviewChangedSetup: true })
  const stale = stateWith('git', { r1: { all: { approvedAt: 1 } } })
  stale.openModal = (_, data) => {
    if (typeof data?.onResolve === 'function') {
      data.onResolve('skip')
    }
  }
  expect(
    await confirmCreatedWorktreeSetupContent(
      () => stale,
      'r1',
      'echo changed',
      'local',
      'created-branch',
      'workspace',
      () => false
    )
  ).toEqual({ decision: 'skip', skipReason: 'declined', hasSharedScript: true })
})
