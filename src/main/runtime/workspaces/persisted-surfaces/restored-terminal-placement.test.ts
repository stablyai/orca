import { describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RuntimePtyController } from '../../terminal/lifecycle/runtime-pty-controller-contract'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import type { WindowLayoutCommand } from '../../terminal/layout/runtime-layout-apply'
import type { LayoutApplyReply } from '../../../../shared/workspace-layout/workspace-layout-command-types'

const WORKTREE = 'repo::/fixture'
const STANDARD = WORKTREE.concat('@@standard')
const REX = WORKTREE.concat('@@rex-fixture')
const UNBOUND_REX = WORKTREE.concat('@@rex-unbound')
const UNBOUND_STANDARD = WORKTREE.concat('@@unbound')
const STANDARD_LEAF = '11111111-1111-4111-8111-111111111111'
const REX_LEAF = '22222222-2222-4222-8222-222222222222'

class RecoveryRuntime extends OrcaRuntimeService {
  readonly sleeping = vi.fn()
  protected override notePaneSleeping(paneKey: string) {
    this.sleeping(paneKey)
  }
  override readonly applyLayoutCommand = vi.fn(
    async (_command: WindowLayoutCommand): Promise<LayoutApplyReply> => ({ ok: true, result: {} })
  )
  protected override async getResolvedWorktreeMap() {
    const git = { path: '/fixture', head: '', branch: '', isBare: false, isMainWorktree: true }
    const worktree: ResolvedWorktree = {
      ...git,
      git,
      id: WORKTREE,
      repoId: 'repo',
      displayName: 'Fixture',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 1,
      parentWorktreeId: null,
      childWorktreeIds: [],
      lineage: null
    }
    return new Map([[WORKTREE, worktree]])
  }
}

function fixture(recoverStandard = false) {
  const session: WorkspaceSessionState = {
    ...getDefaultWorkspaceSession(),
    tabsByWorktree: {
      [WORKTREE]: [
        {
          id: 'tab',
          ptyId: STANDARD,
          worktreeId: WORKTREE,
          title: 'Terminal',
          customTitle: null,
          color: null,
          sortOrder: 0,
          createdAt: 1
        }
      ]
    },
    terminalLayoutsByTabId: {
      tab: {
        root: {
          type: 'split',
          direction: 'vertical',
          first: { type: 'leaf', leafId: STANDARD_LEAF },
          second: { type: 'leaf', leafId: REX_LEAF }
        },
        activeLeafId: STANDARD_LEAF,
        expandedLeafId: null,
        ptyIdsByLeafId: { [STANDARD_LEAF]: STANDARD, [REX_LEAF]: REX }
      }
    }
  }
  const store = {
    getRepos: () => [],
    getRepo: () => undefined,
    getSettings: () => ({}),
    getWorkspaceSession: () => session,
    getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID]
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the startup census reads only the fixture's workspace/session accessors.
  const runtime = new RecoveryRuntime(store as unknown as RuntimeStore, undefined, {
    canRecoverPersistentLocalPtys: () => recoverStandard
  })
  return runtime
}

describe('Rex recovery without the daemon', () => {
  it('observes Rex independently without retiring default-owner evidence or sleeping its bound pane', async () => {
    const runtime = fixture()
    const list = vi.fn(async () =>
      [REX, UNBOUND_REX].map((id) => ({ id, cwd: '/fixture', title: '', worktreeId: WORKTREE }))
    )
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      listProcesses: list
    })
    runtime.markPtyLivenessLive(STANDARD)
    runtime.registerPty(UNBOUND_STANDARD, WORKTREE, null)
    runtime.markPtyLivenessLive(UNBOUND_STANDARD)
    const placement = await runtime.placeUnshownLiveTerminals()
    expect(placement.placed).toEqual([UNBOUND_REX])
    expect(runtime.applyLayoutCommand).toHaveBeenCalledOnce()
    expect(runtime.applyLayoutCommand).toHaveBeenCalledWith(
      expect.objectContaining({ adopt: expect.objectContaining({ ptyId: UNBOUND_REX }) })
    )
    expect(runtime.getPtyLivenessVerdict(UNBOUND_STANDARD)?.status).toBe('live')
    expect(list).toHaveBeenCalledWith(
      LOCAL_EXECUTION_HOST_ID,
      expect.objectContaining({ localBackend: 'rex' })
    )
    expect(runtime.getPtyLivenessVerdict(REX)?.status).toBe('live')
    expect(runtime.getPtyLivenessVerdict(STANDARD)?.status).toBe('live')
    expect(runtime.sleeping.mock.calls).toEqual([['tab:'.concat(STANDARD_LEAF)]])
    runtime['stopFollowingProviderRebinds']?.()
  })

  it('does not mark a saved Rex pane sleeping when its census fails', async () => {
    const runtime = fixture()
    const list = vi.fn(async () => {
      throw new Error('Rex unavailable')
    })
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      listProcesses: list
    })
    await runtime.placeUnshownLiveTerminals()
    expect(list).toHaveBeenCalledOnce()
    expect(runtime.sleeping.mock.calls).toEqual([['tab:'.concat(STANDARD_LEAF)]])
    runtime['stopFollowingProviderRebinds']?.()
  })
})

describe('independent local recovery with the daemon', () => {
  it('places standard terminals before the Rex census settles and preserves failed-owner bindings', async () => {
    const runtime = fixture(true)
    const pending = Promise.withResolvers<never>()
    const standard = [{ id: UNBOUND_STANDARD, cwd: '/fixture', title: '', worktreeId: WORKTREE }]
    const list = vi.fn<NonNullable<RuntimePtyController['listProcesses']>>(async (_host, opts) =>
      opts?.localBackend === 'rex' ? pending.promise : standard
    )
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      listProcesses: list
    })
    runtime.markPtyLivenessLive(REX)
    const pass = runtime.placeUnshownLiveTerminals()
    try {
      await vi.waitFor(() =>
        expect(runtime.applyLayoutCommand).toHaveBeenCalledWith(
          expect.objectContaining({ adopt: expect.objectContaining({ ptyId: UNBOUND_STANDARD }) })
        )
      )
      expect(list).toHaveBeenCalledTimes(2)
    } finally {
      pending.reject(new Error('Rex unavailable'))
      await expect(pass).resolves.toEqual({ placed: [UNBOUND_STANDARD], declined: [] })
      runtime['stopFollowingProviderRebinds']?.()
    }
    expect(runtime.sleeping.mock.calls).toEqual([['tab:'.concat(STANDARD_LEAF)]])
    expect(runtime.getPtyLivenessVerdict(REX)?.status).toBe('live')
  })

  it('restores Rex when standard inventory fails, without sleeping the standard pane', async () => {
    const runtime = fixture(true)
    const list = vi.fn<NonNullable<RuntimePtyController['listProcesses']>>(async (_host, opts) => {
      if (opts?.localBackend !== 'rex') {
        throw new Error('standard unavailable')
      }
      return [{ id: UNBOUND_REX, cwd: '/fixture', title: '', worktreeId: WORKTREE }]
    })
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      listProcesses: list
    })
    runtime.markPtyLivenessLive(STANDARD)
    try {
      await expect(runtime.placeUnshownLiveTerminals()).resolves.toEqual({
        placed: [UNBOUND_REX],
        declined: []
      })
      expect(runtime.sleeping.mock.calls).toEqual([['tab:'.concat(REX_LEAF)]])
      expect(runtime.getPtyLivenessVerdict(STANDARD)?.status).toBe('live')
    } finally {
      runtime['stopFollowingProviderRebinds']?.()
    }
  })
})
