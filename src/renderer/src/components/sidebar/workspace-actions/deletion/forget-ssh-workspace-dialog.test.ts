// @vitest-environment happy-dom
import { createElement } from 'react'
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { runWorktreeDelete } from './delete-worktree-flow'
import {
  ForgetSshWorkspaceDialog,
  isForgetWorkspaceSelectionCurrent
} from './ForgetSshWorkspaceDialog'

const REPO_ID = 'ssh-repo'
const WORKTREE_PATH = '/srv/ssh-repo'
const WORKTREE_ID = `${REPO_ID}::${WORKTREE_PATH}`

describe('orphaned SSH main forget flow and retained replacement callback', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useAppStore.setState({
      repos: [],
      worktreesByRepo: {},
      sshTargetLabels: new Map(),
      removedSshTargetLabels: new Map(),
      sshConnectionStates: new Map(),
      activeModal: 'none',
      modalData: null
    })
  })

  afterEach(() => {
    cleanup()
  })

  it.each([
    { label: 'saved', sshTargetLabels: new Map([['host-a', 'Box A']]), expectedKind: 'saved' },
    { label: 'ghost', sshTargetLabels: new Map(), expectedKind: 'ghost' }
  ] as const)(
    'routes $label SSH main orphan to forget-ssh-workspace preserving its SSH target and accepts selection only while project is absent',
    ({ sshTargetLabels, expectedKind }) => {
      const mainWorktree = makeWorktree({
        id: WORKTREE_ID,
        repoId: REPO_ID,
        path: WORKTREE_PATH,
        isMainWorktree: true,
        hostId: 'ssh:host-a',
        instanceId: 'inst-1'
      })
      useAppStore.setState({
        repos: [],
        worktreesByRepo: { [REPO_ID]: [mainWorktree] },
        sshTargetLabels
      })

      runWorktreeDelete(WORKTREE_ID, { expectedHostId: 'ssh:host-a' })

      const state = useAppStore.getState()
      expect(state.activeModal).toBe('forget-ssh-workspace')
      expect(state.modalData).toMatchObject({
        worktreeId: WORKTREE_ID,
        resolution: { kind: expectedKind, targetId: 'host-a' }
      })

      const identity = [{ id: WORKTREE_ID, instanceId: 'inst-1', hostId: 'ssh:host-a' as const }]
      expect(
        isForgetWorkspaceSelectionCurrent(state, identity, {
          kind: expectedKind,
          targetId: 'host-a'
        })
      ).toBe(true)

      useAppStore.setState({
        repos: [
          {
            id: REPO_ID,
            path: WORKTREE_PATH,
            displayName: 'ssh-repo',
            badgeColor: '#000',
            addedAt: 0,
            connectionId: 'host-a'
          }
        ]
      })
      expect(
        isForgetWorkspaceSelectionCurrent(useAppStore.getState(), identity, {
          kind: expectedKind,
          targetId: 'host-a'
        })
      ).toBe(false)
    }
  )

  it('skips onDeleted when removal returns replacementCheckoutAtPath and calls it on real removal', async () => {
    const worktree = makeWorktree({
      id: WORKTREE_ID,
      repoId: REPO_ID,
      path: WORKTREE_PATH,
      hostId: 'ssh:host-a',
      instanceId: 'inst-1'
    })
    const onDeleted = vi.fn()
    const removeWorktree = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, replacementCheckoutAtPath: true })
      .mockResolvedValueOnce({ ok: true })
    useAppStore.setState({
      repos: [],
      worktreesByRepo: { [REPO_ID]: [worktree] },
      sshTargetLabels: new Map([['host-a', 'Box A']]),
      removeWorktree,
      modalData: {
        worktreeId: WORKTREE_ID,
        worktreeDeleteIdentities: [{ id: WORKTREE_ID, instanceId: 'inst-1', hostId: 'ssh:host-a' }],
        displayName: 'ssh-repo',
        resolution: { kind: 'saved', targetId: 'host-a' },
        onDeleted
      }
    })

    const replaced = render(createElement(ForgetSshWorkspaceDialog))
    fireEvent.click(replaced.getByRole('button', { name: 'Remove from Orca' }))
    await waitFor(() => expect(removeWorktree).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(useAppStore.getState().activeModal).toBe('none'))
    expect(onDeleted).not.toHaveBeenCalled()
    replaced.unmount()

    useAppStore.setState({
      activeModal: 'forget-ssh-workspace',
      modalData: {
        worktreeId: WORKTREE_ID,
        worktreeDeleteIdentities: [{ id: WORKTREE_ID, instanceId: 'inst-1', hostId: 'ssh:host-a' }],
        displayName: 'ssh-repo',
        resolution: { kind: 'saved', targetId: 'host-a' },
        onDeleted
      }
    })
    const removed = render(createElement(ForgetSshWorkspaceDialog))
    fireEvent.click(removed.getByRole('button', { name: 'Remove from Orca' }))
    await waitFor(() => expect(removeWorktree).toHaveBeenCalledTimes(2))
    await waitFor(() =>
      expect(onDeleted).toHaveBeenCalledWith([{ id: WORKTREE_ID, executionHostId: 'ssh:host-a' }])
    )
  })
})
