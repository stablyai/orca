import { makeAutomation } from '../../components/automations/automations-page-fixtures'
import { useAppStore } from '@/store/index'
import { confirmAutomationSaveSetup } from '../../components/automations/authoring/automation-setup-review'
import { describe, expect, it, vi } from 'vitest'
import { confirmWorkspaceSetupDecision } from '../../lib/workspace/creation/setup/workspace-setup-trust'
import type { AppState } from '@/store/types'
import { confirmIssueCommandReadResult } from './issue-command-confirmation'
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
  it('requires explicit repo-wide trust rather than another hook kind approval', () => {
    expect(
      isDesktopHookRepoTrusted(stateWith('folder', setupApproved), 'r1', 'workspace', 'archive')
    ).toBe(false)
    expect(
      isDesktopHookRepoTrusted(stateWith('git', setupApproved), 'r1', 'workspace', 'archive')
    ).toBe(false)
    expect(
      isDesktopHookRepoTrusted(
        stateWith('git', { r1: { vmRecipe: { contentHash: 'v1', approvedAt: 1 } } }),
        'r1',
        'workspace',
        'archive'
      )
    ).toBe(false)
    const all = { r1: { ...setupApproved.r1, all: { approvedAt: 1 } } }
    expect(isDesktopHookRepoTrusted(stateWith('folder', all), 'r1', 'workspace', 'archive')).toBe(
      true
    )
    expect(isDesktopHookRepoTrusted(stateWith('git', all), 'r1', 'workspace', 'archive')).toBe(true)
  })

  it('honors an exact stored archive hash on a single host without re-prompting', async () => {
    const hash = 'd1c14b5d0a82d735762af44c27b4d28cccd066c56c44226696e267023cde858c'
    const state = stateWith('git', { r1: { archive: { contentHash: hash, approvedAt: 1 } } })
    expect(await confirmScriptContent(state, 'r1', 'archive', 'echo fixture')).toEqual({
      decision: 'run',
      approvedContentHash: hash,
      approvedContentHashes: [hash]
    })
  })
})

it('reports a fresh Always trust for a VM as revocable repo-wide trust', async () => {
  const saved = { r1: { all: { approvedAt: 1 } } }
  const state = Object.assign(stateWith('git', {}), {
    askHookQuestion: (data: {
      onResolve: (decision: 'trust', persistence: Promise<typeof saved>) => void
    }) => data.onResolve('trust', Promise.resolve(saved))
  })
  const args = ['local', undefined, undefined, undefined, 'vm'] as const
  expect(
    await confirmScriptContent(state, 'r1', 'issueCommand', 'echo fixture', ...args)
  ).toMatchObject({ decision: 'run', repoWideTrusted: true })
})

it('lets Run once cover only the same issue command text', async () => {
  let prompts = 0
  const state = Object.assign(stateWith('git', {}), {
    askHookQuestion: (data: { onResolve: (decision: 'skip') => void }) => {
      prompts += 1
      data.onResolve('skip')
    }
  })
  const confirm = (sharedContent: string) =>
    confirmIssueCommandReadResult(
      state,
      'r1',
      'local',
      {
        status: 'ok',
        source: 'shared',
        sharedContent,
        localContent: null,
        effectiveContent: sharedContent,
        localFilePath: ''
      },
      undefined,
      'workspace',
      'echo one'
    )
  expect(await confirm('echo one')).toEqual({ trustDecision: 'run' })
  expect(prompts).toBe(0)
  expect(await confirm('echo two')).toEqual({ trustDecision: 'skip', answer: 'declined' })
  expect(prompts).toBe(1)
})

it('asks before running text that was only approved as a review prompt', async () => {
  const hash = 'd1c14b5d0a82d735762af44c27b4d28cccd066c56c44226696e267023cde858c'
  const approval = { contentHash: hash, approvedAt: 1 }
  const asked: unknown[] = []
  const state = stateWith('git', { r1: { reviewCommand: approval } })
  state.openModal = (_modal, data) => {
    asked.push(data?.scriptKind)
    if (typeof data?.onResolve === 'function') {
      data.onResolve('skip')
    }
  }
  const confirm = (kind: 'issueCommand' | 'reviewCommand', context: 'workspace' | 'vm') =>
    confirmScriptContent(
      state,
      'r1',
      kind,
      'echo fixture',
      'local',
      undefined,
      undefined,
      undefined,
      context
    )
  expect((await confirm('reviewCommand', 'vm')).decision).toBe('run')
  expect((await confirm('issueCommand', 'vm')).decision).toBe('skip')
  expect((await confirm('issueCommand', 'workspace')).decision).toBe('skip')
  expect(asked).toEqual(['issueCommand', 'issueCommand'])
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
    expect(await inspect(stateWith('folder', unrelated))).toEqual({
      setupDecision: 'skip',
      trustDecision: 'skip',
      setupNotChecked: true
    })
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
  state.askHookQuestion = (data) => {
    if (typeof data?.onResolve === 'function') {
      data.onResolve('run')
    }
  }
  expect(await confirmScriptContent(state, 'r1', 'setup', 'echo fixture')).toEqual({
    decision: 'run',
    approvedContentHash: 'd1c14b5d0a82d735762af44c27b4d28cccd066c56c44226696e267023cde858c'
  })
})
