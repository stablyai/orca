import { afterEach, expect, it, vi } from 'vitest'
import { installWindowOwnershipSelectionSync } from '@/runtime/window-ownership/window-ownership-selection-sync'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { workspaceIdentityOf } from '../../../../../shared/window-ownership/window-claims'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { buildComposerCardProps } from '@/hooks/composer-state/card-projection/composer-card-props'
import type { ComposerModel } from '@/hooks/composer-state/composer-model'
import { ORCA_RENDERER_UNLOAD_PREVENTED_EVENT } from '../../../../../shared/app-lifecycle/shutdown/renderer-shutdown-events'
import {
  installActiveWorktreeRemovalSuccessor,
  leaveActiveWorktreeBeingDeleted
} from './active-worktree-removal-successor'
import { invalidateWorkspaceNavigation, navigateHistoryStep } from './deferred-workspace-navigation'
import { loadWorktreeActivation } from './lazy-worktree-activation'

vi.mock('./worktree-activation', () => {
  throw new TypeError('Failed to fetch dynamically imported module: /assets/worktree-activation.js')
})

afterEach(() => {
  invalidateWorkspaceNavigation()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function interceptRecovery(): string[] {
  const effects: string[] = []
  const win = new EventTarget()
  vi.stubGlobal(
    'window',
    Object.assign(win, {
      sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      api: {
        app: {
          awaitBeforeUnloadCheckpoint: async () => {
            effects.push('checkpoint')
          }
        }
      },
      location: {
        reload() {
          effects.push('reload')
          win.dispatchEvent(new Event(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT))
        }
      }
    })
  )
  return effects
}

it.each([false, true])(
  'recovery after cancelled Back requires another live consumer (%s)',
  async (shared) => {
    const effects = interceptRecovery()
    const bridge = new AbortController()
    navigateHistoryStep(() => 'needs-activation', bridge.signal)
    const load = loadWorktreeActivation(() => shared)
    bridge.abort()
    await expect(load).rejects.toThrow()
    expect(effects).toEqual(shared ? ['checkpoint', 'reload'] : [])
  }
)

const row = makeWorktree({ id: 'repo::/feature', repoId: 'repo', hostId: 'local' })
const sibling = makeWorktree({ id: 'repo::/sibling', repoId: 'repo', hostId: 'local' })

it.each(['catalog', 'deletion', 'ownership'])(
  'withdraws main recovery when %s removes the last local successor',
  async (change) => {
    const effects = interceptRecovery()
    const unsubs: (() => void)[] = []
    const departed = { [workspaceIdentityOf('local', row.id)]: 'elsewhere' }
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: departed }, { hydrated: true })
    useAppStore.setState({
      workspaceSessionReady: true,
      activeView: 'terminal',
      activeWorktreeId: row.id,
      activeWorkspaceExecutionHostId: 'local',
      worktreesByRepo: { repo: [row, sibling] }
    })
    installWindowOwnershipSelectionSync(unsubs)
    try {
      await Promise.resolve()
      expect(useAppStore.getState().activeWorktreeId).toBe(row.id)
      if (change === 'catalog') {
        useAppStore.setState({ worktreesByRepo: { repo: [row] } })
      } else if (change === 'deletion') {
        useAppStore.setState({
          deleteStateByWorktreeId: {
            [sibling.id]: {
              isDeleting: true,
              error: null,
              canForceDelete: false,
              forceDeleteReason: null
            }
          }
        })
      } else {
        const ownerByWorkspace = {
          ...departed,
          [workspaceIdentityOf('local', sibling.id)]: 'elsewhere'
        }
        setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace }, { hydrated: true })
      }
      expect(useAppStore.getState().activeWorktreeId).toBeNull()
      await expect(loadWorktreeActivation()).rejects.toThrow()
      expect(effects).toEqual([])
    } finally {
      unsubs.forEach((stop) => stop())
      setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} }, { hydrated: false })
    }
  }
)

it('clears a retired selection and withdraws recovery when its last sibling disappears', async () => {
  const effects = interceptRecovery()
  const retired = { ...row, removing: true, removalRecorded: true } as const
  useAppStore.setState({
    activeView: 'terminal',
    activeWorktreeId: row.id,
    activeWorkspaceExecutionHostId: 'local',
    worktreesByRepo: { repo: [retired, sibling] }
  })
  const stop = installActiveWorktreeRemovalSuccessor()
  try {
    await Promise.resolve()
    expect(useAppStore.getState().activeWorktreeId).toBe(row.id)
    useAppStore.setState({ worktreesByRepo: { repo: [retired] } })
    expect(useAppStore.getState().activeWorktreeId).toBeNull()
    await expect(loadWorktreeActivation(() => false)).rejects.toThrow()
    expect(effects).toEqual([])
  } finally {
    stop()
  }
})

it.each(['retired', 'dropped', 'deleting'])(
  'withdraws cold %s selection recovery on departure',
  async (phase) => {
    const effects = interceptRecovery()
    const retired = phase === 'retired'
    useAppStore.setState({
      activeView: 'terminal',
      activeWorktreeId: row.id,
      activeWorkspaceExecutionHostId: 'local',
      worktreesByRepo: {
        repo: [retired ? { ...row, removing: true, removalRecorded: true } : row, sibling]
      }
    })
    const stop = installActiveWorktreeRemovalSuccessor()
    if (phase === 'dropped') {
      useAppStore.setState({ activeWorktreeId: null, worktreesByRepo: { repo: [sibling] } })
    } else if (phase === 'deleting') {
      useAppStore.setState({
        deleteStateByWorktreeId: {
          [row.id]: {
            isDeleting: true,
            error: null,
            canForceDelete: false,
            forceDeleteReason: null
          }
        }
      })
      leaveActiveWorktreeBeingDeleted([row])
    }
    await Promise.resolve()
    useAppStore.setState({ activeView: 'settings' })
    stop()
    const bridge = new AbortController()
    navigateHistoryStep(() => 'needs-activation', bridge.signal)
    bridge.abort()
    await expect(loadWorktreeActivation(() => false)).rejects.toThrow()
    expect(effects).toEqual([])
  }
)

it.each(['dismissed', 'cancelled'])(
  'withdraws a %s composer branch activation from shared recovery',
  async (change) => {
    const effects = interceptRecovery()
    useAppStore.setState({ activeModal: 'create-worktree', worktreesByRepo: { repo: [row] } })
    let cancelled = false
    const model: Partial<ComposerModel> = {
      repoId: 'repo',
      reuseSelectedBranch: true,
      reuseEligibleBranch: 'feature',
      selectedRepoExecutionHostId: 'local',
      eligibleRepos: [],
      isSubmissionCancelled: () => cancelled
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the existing-branch projection is used.
    buildComposerCardProps(model as ComposerModel).cardProps.onOpenSelectedBranchWorkspace!()
    if (change === 'dismissed') {
      useAppStore.getState().closeModal()
    } else {
      cancelled = true
    }
    await expect(loadWorktreeActivation(() => false)).rejects.toThrow()
    expect(effects).toEqual([])
  }
)
