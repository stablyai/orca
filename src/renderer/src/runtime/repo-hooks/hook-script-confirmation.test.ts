import { makeAutomation } from '../../components/automations/automations-page-fixtures'
import { useAppStore } from '@/store/index'
import { confirmAutomationSaveSetup } from '../../components/automations/authoring/automation-setup-review'
import { describe, expect, it, vi } from 'vitest'
import { confirmWorkspaceSetupDecision } from '../../lib/workspace/creation/setup/workspace-setup-trust'
import type { AppState } from '@/store/types'
import { confirmIssueCommandReadResult } from './issue-command-confirmation'
import {
  withOrcaHookRepoAlwaysTrusted,
  withOrcaHookScriptConfirmed
} from '#shared/workspace-setup/hooks/orca-hook-trust-entries'
import type { RepoHookSettings } from '#shared/workspace-setup/orca-yaml-hook-types'
import { confirmScriptContent, isDesktopHookRepoTrusted } from './hook-script-confirmation'
import { hashOrcaHookScript } from './orca-hook-trust'

function stateWith(
  kind: 'git' | 'folder',
  trust: AppState['trustedOrcaHooks'],
  hookSettings?: Partial<RepoHookSettings>
): AppState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the trust check reads only repos, projectGroups and trustedOrcaHooks.
  return {
    repos: [
      {
        id: 'r1',
        path: '/projects/shared',
        displayName: 'shared',
        kind,
        ...(hookSettings
          ? { hookSettings: { mode: 'auto', scripts: { setup: '', archive: '' }, ...hookSettings } }
          : {})
      }
    ],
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
    openModal: (
      _modal: string,
      data: { onResolve: (decision: 'trust', persistence: Promise<typeof saved>) => void }
    ) => data.onResolve('trust', Promise.resolve(saved))
  })
  const args = ['local', undefined, undefined, undefined, 'vm'] as const
  expect(
    await confirmScriptContent(state, 'r1', 'issueCommand', 'echo fixture', ...args)
  ).toMatchObject({ decision: 'run', repoWideTrusted: true })
})

it('lets Run once cover only the same issue command text', async () => {
  let prompts = 0
  const state = Object.assign(stateWith('git', {}), {
    openModal: (_modal: string, data: { onResolve: (decision: 'skip') => void }) => {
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
      trustDecision: 'skip'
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

describe('opt-in per-version setup trust on single-host repos (#80825)', () => {
  it('offers Trust this version instead of Always trust, saves the hash, runs matching setup silently, and re-prompts on change', async () => {
    const scriptV1 = 'pnpm install'
    const scriptV2 = 'pnpm install && pnpm build'
    const hashV1 = await hashOrcaHookScript(scriptV1)
    const hashV2 = await hashOrcaHookScript(scriptV2)
    let trust: AppState['trustedOrcaHooks'] = {}
    const openedModals: Record<string, unknown>[] = []

    const makeState = (): AppState => {
      const state = stateWith('git', trust, { setupTrustPolicy: 'per-version' })
      state.openModal = (_modal, data) => {
        if (data) {
          openedModals.push(data)
        }
        if (typeof data?.onResolve === 'function') {
          const contentHash = typeof data.contentHash === 'string' ? data.contentHash : ''
          trust = withOrcaHookScriptConfirmed(trust, 'r1', 'setup', contentHash, 10)
          data.onResolve('trust-version', Promise.resolve(trust))
        }
      }
      return state
    }

    const first = await confirmScriptContent(makeState(), 'r1', 'setup', scriptV1)
    expect(openedModals).toHaveLength(1)
    expect(openedModals[0]).toMatchObject({
      trustVersion: true,
      versionOnly: true,
      repoWideTrust: false,
      previouslyApproved: false
    })
    expect(first).toEqual({
      decision: 'run',
      approvedContentHash: hashV1,
      approvedContentHashes: [hashV1]
    })

    // Matching setup script runs without prompting.
    const second = await confirmScriptContent(makeState(), 'r1', 'setup', scriptV1)
    expect(openedModals).toHaveLength(1)
    expect(second).toEqual({
      decision: 'run',
      approvedContentHash: hashV1,
      approvedContentHashes: [hashV1],
      projectSetupApproved: true
    })

    // Changed setup script re-prompts and marks previouslyApproved so the dialog notes the change.
    const third = await confirmScriptContent(makeState(), 'r1', 'setup', scriptV2)
    expect(openedModals).toHaveLength(2)
    expect(openedModals[1]).toMatchObject({
      trustVersion: true,
      versionOnly: true,
      repoWideTrust: false,
      previouslyApproved: true
    })
    expect(third).toEqual({
      decision: 'run',
      approvedContentHash: hashV2,
      approvedContentHashes: [hashV2, hashV1]
    })
  })

  it('ignores repo-wide Always trust for setup when setupTrustPolicy is per-version and leaves Run once non-persisting', async () => {
    const script = 'pnpm install'
    const hash = await hashOrcaHookScript(script)
    const alwaysTrusted = withOrcaHookRepoAlwaysTrusted({}, 'r1', 1)
    const state = stateWith('git', alwaysTrusted, { setupTrustPolicy: 'per-version' })
    expect(isDesktopHookRepoTrusted(state, 'r1', 'workspace', 'setup')).toBe(false)
    expect(isDesktopHookRepoTrusted(state, 'r1', 'workspace', 'archive')).toBe(true)

    const openedModals: Record<string, unknown>[] = []
    state.openModal = (_modal, data) => {
      if (data) {
        openedModals.push(data)
      }
      if (typeof data?.onResolve === 'function') {
        data.onResolve('run')
      }
    }

    const res = await confirmScriptContent(state, 'r1', 'setup', script)
    expect(openedModals).toHaveLength(1)
    expect(openedModals[0]).toMatchObject({
      trustVersion: true,
      repoWideTrust: false
    })
    expect(res).toEqual({
      decision: 'run',
      approvedContentHash: hash
    })
  })

  it('does not let a per-version setup hash satisfy desktop issueCommand or archive trust', async () => {
    const setupHash = await hashOrcaHookScript('pnpm install')
    const setupOnly = withOrcaHookScriptConfirmed({}, 'r1', 'setup', setupHash, 1)
    const state = stateWith('git', setupOnly, { setupTrustPolicy: 'per-version' })

    expect(isDesktopHookRepoTrusted(state, 'r1', 'workspace', 'issueCommand')).toBe(false)
    const switchedBack = stateWith('git', setupOnly, { setupTrustPolicy: 'always' })
    expect(isDesktopHookRepoTrusted(switchedBack, 'r1', 'workspace', 'issueCommand')).toBe(false)
    expect(isDesktopHookRepoTrusted(state, 'r1', 'workspace', 'archive')).toBe(false)

    const openedModals: Record<string, unknown>[] = []
    state.openModal = (_modal, data) => {
      if (data) {
        openedModals.push(data)
      }
      if (typeof data?.onResolve === 'function') {
        data.onResolve('skip')
      }
    }

    const res = await confirmScriptContent(state, 'r1', 'issueCommand', 'claude "/fix {{issue}}"')
    expect(openedModals).toHaveLength(1)
    expect(openedModals[0]).toMatchObject({ scriptKind: 'issueCommand' })
    expect(res.decision).toBe('skip')
  })
})
