// Adversarial rollback, throw, isolation, ownership, and PTY-binding tests for durable mutation group commit.

import { describe, expect, it, vi } from 'vitest'
import {
  MAIN_WINDOW_KEY,
  projectIdentityOf,
  workspaceIdentityOf
} from '../../../../shared/window-ownership/window-claims'
import { wt } from '../../../../shared/window-ownership/window-ownership.test-fixture'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { cloneWorkspaceSessionState } from '../../restoring-sessions/session-owner-fields'
import { rollbackWorkspaceSessionAfterFailedAsyncWrite } from '../../restoring-sessions/workspace-session-write-rollback'
import { closeLeafOrTab } from '../../terminal-topology/terminal-topology-commit'
import { WindowOwnershipService } from '../../../runtime/window-ownership/window-ownership'
import type { WindowOwnershipPorts } from '../../../runtime/window-ownership/window-ownership-ports'
import type { Store } from '../store'
import {
  createAdversarialHarness,
  deterministicUuid,
  LOCAL_HOST,
  LOCAL_WS,
  REMOTE_HOST,
  REMOTE_WS,
  snapshotAll
} from './durable-mutation-group-commit-adversarial.test-fixture'

vi.mock('../../../../shared/workspace-layout/layout-owner-switch', () => ({
  ORCA_LAYOUT_OWNER_IS_MAIN: true
}))

describe('durable mutation group commit — adversarial rollback & isolation', () => {
  it('persists earlier applied mutations before freezing on a mid-batch throw, and rolls them back if that prefix save fails', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      // Case 1: prefix save succeeds — matches one-at-a-time where p0 commits before p1 throws.
      const harness = await createAdversarialHarness()
      const gate = harness.pauseWrite()
      const trigger = harness.store.applyLayoutCommand(
        {
          type: 'renameTab',
          workspace: LOCAL_WS,
          tabId: harness.seedTabs.localTab1.tabId,
          kind: 'custom',
          title: 'before-throw-batch'
        },
        [LOCAL_HOST]
      )
      await gate.started.promise

      const savedTabId = 'saved-before-throw'
      const savedLeafId = deterministicUuid(501)
      const p0 = harness.store.applyLayoutCommand(
        { type: 'createTerminalTab', workspace: LOCAL_WS, tabId: savedTabId, leafId: savedLeafId },
        [LOCAL_HOST]
      )
      const p1 = harness.store.runDurableMutation(
        () => {
          throw new Error('injected_mid_batch_apply_throw')
        },
        { batchable: true }
      )
      const p2 = harness.store.applyLayoutCommand(
        {
          type: 'renameTab',
          workspace: LOCAL_WS,
          tabId: harness.seedTabs.localTab1.tabId,
          kind: 'custom',
          title: 'after-throw'
        },
        [LOCAL_HOST]
      )

      gate.finish.resolve()
      await trigger
      const [r0, r1, r2] = await Promise.allSettled([p0, p1, p2])

      expect(r0.status).toBe('fulfilled')
      expect(r1.status).toBe('rejected')
      if (r1.status === 'rejected') {
        expect(String(r1.reason)).toContain('injected_mid_batch_apply_throw')
      }
      expect(r2.status).toBe('rejected')

      const diskTabs = harness.readDiskState().workspaceSession.tabsByWorktree[LOCAL_WS] ?? []
      const memTabs = harness.store.getWorkspaceSession(LOCAL_HOST).tabsByWorktree[LOCAL_WS] ?? []
      const frameTabs = harness.frames.layouts.get(LOCAL_WS)?.tabs ?? []
      expect(diskTabs.some((t) => t.id === savedTabId)).toBe(true)
      expect(memTabs.some((t) => t.id === savedTabId)).toBe(true)
      expect(frameTabs.some((t) => t.id === savedTabId)).toBe(true)

      // Case 2: prefix save itself fails — p0 rolls back and rejects across disk, memory, and frames.
      const failHarness = await createAdversarialHarness()
      const failGate = failHarness.pauseWrite()
      const failTrigger = failHarness.store.applyLayoutCommand(
        {
          type: 'renameTab',
          workspace: LOCAL_WS,
          tabId: failHarness.seedTabs.localTab1.tabId,
          kind: 'custom',
          title: 'before-failed-prefix'
        },
        [LOCAL_HOST]
      )
      await failGate.started.promise

      const ghostTabId = 'ghost-prefix-save-failed'
      const ghostLeafId = deterministicUuid(502)
      const fp0 = failHarness.store.applyLayoutCommand(
        { type: 'createTerminalTab', workspace: LOCAL_WS, tabId: ghostTabId, leafId: ghostLeafId },
        [LOCAL_HOST]
      )
      const fp1 = failHarness.store.runDurableMutation(
        () => {
          throw new Error('injected_mid_batch_apply_throw')
        },
        { batchable: true }
      )

      const prefixGate = failHarness.pauseWrite()
      failGate.finish.resolve()
      await failTrigger
      await prefixGate.started.promise
      failHarness.authority.failNextWrite()
      prefixGate.finish.resolve()
      const [fr0, fr1] = await Promise.allSettled([fp0, fp1])

      expect(fr0.status).toBe('rejected')
      expect(fr1.status).toBe('rejected')
      expect(
        (failHarness.readDiskState().workspaceSession.tabsByWorktree[LOCAL_WS] ?? []).some(
          (t) => t.id === ghostTabId
        )
      ).toBe(false)
      expect(
        (failHarness.store.getWorkspaceSession(LOCAL_HOST).tabsByWorktree[LOCAL_WS] ?? []).some(
          (t) => t.id === ghostTabId
        )
      ).toBe(false)
      expect(
        (failHarness.frames.layouts.get(LOCAL_WS)?.tabs ?? []).some((t) => t.id === ghostTabId)
      ).toBe(false)
    } finally {
      errSpy.mockRestore()
    }
  })

  it('does not resolve a closeTabs as kept-for-retry when a later command in the same batch throws and freezes persistence', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const harness = await createAdversarialHarness()
      const gate = harness.pauseWrite()
      const trigger = harness.store.applyLayoutCommand(
        {
          type: 'renameTab',
          workspace: LOCAL_WS,
          tabId: harness.seedTabs.localTab1.tabId,
          kind: 'custom',
          title: 'trigger'
        },
        [LOCAL_HOST]
      )
      await gate.started.promise

      // closeTabs (keepOnWriteFailure: true) starts the batch; throwing mutation joins the same batch.
      const pClose = harness.store.applyLayoutCommand(
        {
          type: 'closeTabs',
          workspace: LOCAL_WS,
          tabIds: [harness.seedTabs.localTab2.tabId],
          force: true
        },
        [LOCAL_HOST]
      )
      const pThrow = harness.store.runDurableMutation(() => {
        throw new Error('boom_after_close')
      })

      gate.finish.resolve()
      await trigger
      const [closeRes, throwRes] = await Promise.allSettled([pClose, pThrow])
      expect(throwRes.status).toBe('rejected')

      // Persistence was frozen/closed by pThrow, so pClose cannot resolve kept-for-retry while
      // leaving the closed tab permanently on disk and absent from memory.
      const diskHasClosedTab = (
        harness.readDiskState().workspaceSession.tabsByWorktree[LOCAL_WS] ?? []
      ).some((t) => t.id === harness.seedTabs.localTab2.tabId)
      const memHasClosedTab = (
        harness.store.getWorkspaceSession(LOCAL_HOST).tabsByWorktree[LOCAL_WS] ?? []
      ).some((t) => t.id === harness.seedTabs.localTab2.tabId)

      expect(closeRes.status === 'fulfilled' && diskHasClosedTab && !memHasClosedTab).toBe(false)
    } finally {
      errSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })

  it('matches one-at-a-time execution when a view-only createEmptyGroup (persist: false) follows a dirty edit in a failed batch', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const seq = await createAdversarialHarness()
      const batched = await createAdversarialHarness()

      const seqGroupId = seq.store.getWorkspaceSession(LOCAL_HOST).tabGroups?.[LOCAL_WS]?.[0]?.id
      const batchedGroupId =
        batched.store.getWorkspaceSession(LOCAL_HOST).tabGroups?.[LOCAL_WS]?.[0]?.id
      expect(seqGroupId).toBeTruthy()
      expect(batchedGroupId).toBeTruthy()

      const dirtyCmd: LayoutCommand = {
        type: 'renameTab',
        workspace: LOCAL_WS,
        tabId: seq.seedTabs.localTab1.tabId,
        kind: 'custom',
        title: 'will-fail'
      }
      const viewOnlyFor = (besideGroupId: string): LayoutCommand => ({
        type: 'createEmptyGroup',
        workspace: LOCAL_WS,
        groupId: 'adv-empty-group',
        split: { besideGroupId, direction: 'right' }
      })

      seq.authority.setFailAllWrites(true)
      batched.authority.setFailAllWrites(true)

      const seqR0 = await seq.store.applyLayoutCommand(dirtyCmd, [LOCAL_HOST]).then(
        (value) => ({ status: 'fulfilled' as const, value }),
        (reason) => ({ status: 'rejected' as const, reason })
      )
      const seqR1 = await seq.store.applyLayoutCommand(viewOnlyFor(seqGroupId!), [LOCAL_HOST]).then(
        (value) => ({ status: 'fulfilled' as const, value }),
        (reason) => ({ status: 'rejected' as const, reason })
      )

      const [batchedR0, batchedR1] = await Promise.allSettled([
        batched.store.applyLayoutCommand(dirtyCmd, [LOCAL_HOST]),
        batched.store.applyLayoutCommand(viewOnlyFor(batchedGroupId!), [LOCAL_HOST])
      ])

      expect(seqR0.status).toBe('rejected')
      expect(seqR1.status).toBe('fulfilled')
      expect(batchedR0.status).toBe(seqR0.status)
      expect(batchedR1.status).toBe(seqR1.status)
      expect(snapshotAll(batched).heldLocal).toEqual(snapshotAll(seq).heldLocal)
      expect(batched.frames.layouts.get(LOCAL_WS)?.groups.length).toBe(
        seq.frames.layouts.get(LOCAL_WS)?.groups.length
      )
    } finally {
      errSpy.mockRestore()
    }
  })

  it('matches one-at-a-time execution when a refused command (persist: false) follows a dirty edit in a failed batch', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const seq = await createAdversarialHarness()
      const batched = await createAdversarialHarness()

      const dirtyCmd: LayoutCommand = {
        type: 'renameTab',
        workspace: LOCAL_WS,
        tabId: seq.seedTabs.localTab1.tabId,
        kind: 'custom',
        title: 'will-fail'
      }
      const refusedCmd: LayoutCommand = {
        type: 'renameTab',
        workspace: LOCAL_WS,
        tabId: 'missing-tab-id',
        kind: 'custom',
        title: 'never'
      }

      seq.authority.setFailAllWrites(true)
      batched.authority.setFailAllWrites(true)

      const seqR0 = await seq.store.applyLayoutCommand(dirtyCmd, [LOCAL_HOST]).then(
        (value) => ({ status: 'fulfilled' as const, value }),
        (reason) => ({ status: 'rejected' as const, reason })
      )
      const seqR1 = await seq.store.applyLayoutCommand(refusedCmd, [LOCAL_HOST]).then(
        (value) => ({ status: 'fulfilled' as const, value }),
        (reason) => ({ status: 'rejected' as const, reason })
      )

      const [batchedR0, batchedR1] = await Promise.allSettled([
        batched.store.applyLayoutCommand(dirtyCmd, [LOCAL_HOST]),
        batched.store.applyLayoutCommand(refusedCmd, [LOCAL_HOST])
      ])

      expect(seqR0.status).toBe('rejected')
      expect(seqR1).toEqual({ status: 'fulfilled', value: { ok: false, code: 'tab_not_found' } })
      expect(batchedR0.status).toBe('rejected')
      expect(batchedR1).toEqual({
        status: 'fulfilled',
        value: { ok: false, code: 'tab_not_found' }
      })
    } finally {
      errSpy.mockRestore()
    }
  })

  it('rolls back an earlier layout edit when closeLeafOrTab (no rollback, no keepOnWriteFailure) joins the same failed batch', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const seq = await createAdversarialHarness()
      const batched = await createAdversarialHarness()

      const runCloseLeafOrTab = (store: Store) =>
        // Matches OrcaRuntime.closeTerminalSurface (build-headless-mobile-session-browser-tabs.ts:148).
        store.runDurableMutation(
          closeLeafOrTab({
            worktreeId: LOCAL_WS,
            target: { kind: 'tab', tabId: seq.seedTabs.localTab2.tabId },
            options: { force: true, reason: 'user' },
            requestedSession: store.getWorkspaceSession(LOCAL_HOST),
            ownerMatches: () => true,
            hostIds: () => [LOCAL_HOST],
            getSession: (hostId) => store.getWorkspaceSession(hostId),
            setSession: (session, hostId) => store.setWorkspaceSession(session, hostId),
            onClosed: () => {}
          })
        )

      const renameCmd: LayoutCommand = {
        type: 'renameTab',
        workspace: LOCAL_WS,
        tabId: seq.seedTabs.localTab1.tabId,
        kind: 'custom',
        title: 'leaked-rejected-rename'
      }

      seq.authority.setFailAllWrites(true)
      batched.authority.setFailAllWrites(true)

      await seq.store.applyLayoutCommand(renameCmd, [LOCAL_HOST]).catch(() => {})
      await runCloseLeafOrTab(seq.store).catch(() => {})

      const [batchedRename] = await Promise.allSettled([
        batched.store.applyLayoutCommand(renameCmd, [LOCAL_HOST]),
        runCloseLeafOrTab(batched.store)
      ])
      expect(batchedRename.status).toBe('rejected')

      seq.authority.setFailAllWrites(false)
      batched.authority.setFailAllWrites(false)
      await seq.store.flushPendingOrThrowAsync()
      await batched.store.flushPendingOrThrowAsync()

      const seqTab1 = seq.store
        .getWorkspaceSession(LOCAL_HOST)
        .tabsByWorktree[LOCAL_WS]?.find((t) => t.id === seq.seedTabs.localTab1.tabId)
      const batchedTab1 = batched.store
        .getWorkspaceSession(LOCAL_HOST)
        .tabsByWorktree[LOCAL_WS]?.find((t) => t.id === batched.seedTabs.localTab1.tabId)
      const batchedDiskTab1 = batched
        .readDiskState()
        .workspaceSession.tabsByWorktree[LOCAL_WS]?.find(
          (t) => t.id === batched.seedTabs.localTab1.tabId
        )

      expect(seqTab1?.customTitle).toBeNull()
      expect(batchedTab1?.customTitle).toBeNull()
      expect(batchedDiskTab1?.customTitle).toBeNull()
    } finally {
      errSpy.mockRestore()
    }
  })

  it('isolates a setWorkspaceSession-rollback mutation as a solo barrier so an earlier writeRestorable layout edit unwinds cleanly', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      // Case 1: single failed write — renameTab rejects and rolls back; barrier edit commits alone (matches 1-at-a-time).
      const harness = await createAdversarialHarness()

      // Exact rollback pattern in commitWorkspaceSessionEdit (worktree-terminal-stop.ts:139)
      // and RuntimeLegacyWorkerTerminalRecoveryPersistence.
      const runClonedSessionEdit = (target: Awaited<ReturnType<typeof createAdversarialHarness>>) =>
        target.store.runDurableMutation(() => {
          const original = cloneWorkspaceSessionState(target.store.getWorkspaceSession(REMOTE_HOST))
          const next = { ...original, activeTabId: 'transient-active' }
          target.store.setWorkspaceSession(next, REMOTE_HOST)
          const staged = cloneWorkspaceSessionState(target.store.getWorkspaceSession(REMOTE_HOST))
          return {
            value: undefined,
            rollback: () => {
              const current = target.store.getWorkspaceSession(REMOTE_HOST)
              const rolledBack = rollbackWorkspaceSessionAfterFailedAsyncWrite(
                original,
                staged,
                current
              )
              if (rolledBack !== current) {
                target.store.setWorkspaceSession(rolledBack, REMOTE_HOST)
              }
            }
          }
        })

      const capturesBefore = harness.authority.captures.length
      harness.authority.failNextWrite()
      const [renameRes, editRes] = await Promise.allSettled([
        harness.store.applyLayoutCommand(
          {
            type: 'renameTab',
            workspace: REMOTE_WS,
            tabId: harness.seedTabs.remoteTab1.tabId,
            kind: 'custom',
            title: 'should-unwind'
          },
          [REMOTE_HOST]
        ),
        runClonedSessionEdit(harness)
      ])

      expect(renameRes.status).toBe('rejected')
      expect(editRes.status).toBe('fulfilled')
      expect(harness.authority.captures.length - capturesBefore).toBe(2)
      expect(
        harness.store
          .getWorkspaceSession(REMOTE_HOST)
          .tabsByWorktree[REMOTE_WS]?.find((t) => t.id === harness.seedTabs.remoteTab1.tabId)
          ?.customTitle
      ).toBeNull()

      // Case 2: all writes fail — both reject and unwind to exact pre-call snapshot.
      const allFail = await createAdversarialHarness()
      const beforeAllFail = snapshotAll(allFail)
      allFail.authority.setFailAllWrites(true)
      const [r1, r2] = await Promise.allSettled([
        allFail.store.applyLayoutCommand(
          {
            type: 'renameTab',
            workspace: REMOTE_WS,
            tabId: allFail.seedTabs.remoteTab1.tabId,
            kind: 'custom',
            title: 'should-unwind'
          },
          [REMOTE_HOST]
        ),
        runClonedSessionEdit(allFail)
      ])
      expect(r1.status).toBe('rejected')
      expect(r2.status).toBe('rejected')
      expect(snapshotAll(allFail)).toEqual(beforeAllFail)
    } finally {
      errSpy.mockRestore()
    }
  })

  it('isolates a pop-out splitGroup as a batch barrier so an earlier failed edit does not break it, and matches one-at-a-time when its own write fails', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const setupPopOut = async () => {
      const harness = await createAdversarialHarness()
      const ws = workspaceIdentityOf(LOCAL_HOST, LOCAL_WS)
      const ptyId = 'pty-popout-1'
      await harness.store.persistPtyBinding(
        {
          worktreeId: LOCAL_WS,
          tabId: harness.seedTabs.localTab2.tabId,
          leafId: harness.seedTabs.localTab2.leafId,
          ptyId,
          mayCreate: false
        },
        LOCAL_HOST
      )
      const liveWindows = new Set<string>([MAIN_WINDOW_KEY])
      const holders = new Map<string, string>([[ptyId, MAIN_WINDOW_KEY]])
      const service = new WindowOwnershipService()
      service.groups.resolveLayoutWorkspace = (key) =>
        key === LOCAL_WS ? ws : workspaceIdentityOf(REMOTE_HOST, key)
      let applyInCommitCalls = 0
      let onAppliedCalls = 0
      let onAppliedAccepted: boolean | void = undefined
      const ports: WindowOwnershipPorts = {
        windows: {
          isLive: (key) => liveWindows.has(key),
          isReady: (key) => liveWindows.has(key),
          openWindow: (req) => {
            liveWindows.add(req.windowKey)
            return true
          },
          waitUntilReady: async (key) => liveWindows.has(key),
          destroyWindow: (key) => {
            liveWindows.delete(key)
          },
          closeWindow: (key) => {
            liveWindows.delete(key)
          },
          focusWindow: () => true,
          requestRelease: async (_wk, req) => ({ transferId: req.transferId, heldInput: {} }),
          notifyReleaseAborted: () => {},
          sendMoveFailed: () => {},
          sendMoved: () => {},
          broadcastChanged: () => {},
          getBounds: () => null,
          listRegisteredWindowKeys: () => [...liveWindows]
        },
        ptys: {
          movePtyToWindow: (id, to) => {
            holders.set(id, to)
            return true
          },
          bindPtyToWindow: (id, owner) => {
            holders.set(id, owner)
          },
          clearPtyHolder: (id) => {
            holders.delete(id)
          }
        },
        persistence: {
          setWindowPayload: () => {},
          clearWindowPayload: () => {}
        },
        catalog: {
          getMembershipInput: () => ({ rows: [wt(LOCAL_WS, 'repo-local')] }),
          getRestoreCatalogSnapshot: () => ({
            registeredProjects: new Set([projectIdentityOf(LOCAL_HOST, 'repo-local')]),
            existingFolderWorkspaces: new Set()
          }),
          hasProject: (_hostId, repoId) => repoId === 'repo-local',
          findWorkspaceRow: (_hostId, workspaceKey) => ({
            exists: workspaceKey === LOCAL_WS,
            isArchived: false
          }),
          getMainActiveWorkspace: () => ({ hostId: LOCAL_HOST, workspaceKey: LOCAL_WS }),
          getMainActiveRepoId: () => 'repo-local'
        },
        layout: {
          publishOwnerChange: (workspaces) => harness.frames.stream.publishOwnerChange(workspaces),
          readWorkspace: (identity) =>
            identity === ws
              ? harness.frames.stream.readPartition(LOCAL_HOST)?.layout.workspaces[LOCAL_WS]
              : undefined,
          hasLayoutPartition: (identity) => identity === ws,
          applyInCommit: async (_identity, command, onApplied, visibility) => {
            applyInCommitCalls++
            const outcome = await harness.store.applyLayoutCommand(command, [LOCAL_HOST], {
              onApplied: (result, workspace) => {
                onAppliedCalls++
                const accepted = onApplied(result, workspace)
                onAppliedAccepted = accepted
                return accepted
              },
              visibility
            })
            return { ...outcome, frameSeq: harness.frames.lastSeq() }
          }
        }
      }
      service.setPorts(ports)
      service.bindPty(ptyId, ws, harness.seedTabs.localTab2.tabId)
      const unsubCommit = harness.frames.stream.onLayoutOperationCommitted(() =>
        service.groups.noteLayoutCommitted()
      )
      return {
        harness,
        ws,
        ptyId,
        holders,
        service,
        unsubCommit,
        counts: () => ({ applyInCommitCalls, onAppliedCalls, onAppliedAccepted })
      }
    }
    try {
      // Case 1: barrier keeps pPopOut in its own write so pEdit failing does not pull pPopOut down.
      const env = await setupPopOut()
      try {
        const { harness, ws, ptyId, holders, service } = env
        const gate = harness.pauseWrite()
        const trigger = harness.store.applyLayoutCommand(
          {
            type: 'renameTab',
            workspace: LOCAL_WS,
            tabId: harness.seedTabs.localTab1.tabId,
            kind: 'custom',
            title: 'trigger'
          },
          [LOCAL_HOST]
        )
        await gate.started.promise

        const pEdit = harness.store.applyLayoutCommand(
          {
            type: 'renameTab',
            workspace: LOCAL_WS,
            tabId: harness.seedTabs.localTab1.tabId,
            kind: 'custom',
            title: 'paired-with-popout'
          },
          [LOCAL_HOST]
        )
        const pPopOut = service.groups.claimTab(
          {
            kind: 'tab',
            hostId: LOCAL_HOST,
            workspaceKey: LOCAL_WS,
            tabId: harness.seedTabs.localTab2.tabId
          },
          'new-window',
          { cause: 'user' }
        )

        for (let i = 0; i < 20 && env.counts().applyInCommitCalls === 0; i++) {
          await Promise.resolve()
        }
        expect(env.counts().applyInCommitCalls).toBe(1)

        const capturesBefore = harness.authority.captures.length
        const gateEdit = harness.pauseWrite()
        gate.finish.resolve()
        await trigger
        await gateEdit.started.promise

        harness.authority.failNextWrite()
        gateEdit.finish.resolve()

        const [editRes, popOutRes] = await Promise.allSettled([pEdit, pPopOut])
        expect(editRes.status).toBe('rejected')
        expect(popOutRes.status).toBe('fulfilled')
        if (popOutRes.status === 'fulfilled') {
          expect(popOutRes.value.ok).toBe(true)
        }
        expect(harness.authority.captures.length - capturesBefore).toBe(2)
        expect(env.counts().onAppliedCalls).toBe(1)
        expect(env.counts().onAppliedAccepted).toBe(true)

        // pEdit rolled back; pPopOut committed alone with consistent disk, memory, ownership, and PTY holder.
        expect(
          harness
            .readDiskState()
            .workspaceSession.tabsByWorktree[LOCAL_WS]?.find(
              (t) => t.id === harness.seedTabs.localTab1.tabId
            )?.customTitle
        ).toBe('trigger')
        expect(harness.readDiskState().workspaceSession.tabGroups?.[LOCAL_WS]?.length ?? 0).toBe(2)
        expect(
          harness.store.getWorkspaceSession(LOCAL_HOST).tabGroups?.[LOCAL_WS]?.length ?? 0
        ).toBe(2)
        const poppedOwner = service.groups.ownerOfTab(ws, harness.seedTabs.localTab2.tabId)
        expect(service.groups.isSplitWorkspace(ws)).toBe(true)
        expect(poppedOwner).not.toBe(MAIN_WINDOW_KEY)
        expect(holders.get(ptyId)).toBe(poppedOwner)
      } finally {
        env.unsubCommit()
      }

      // Case 2: when pPopOut's own write fails, group commit matches one-at-a-time execution.
      const ownFail = await setupPopOut()
      try {
        const { harness, ws, ptyId, holders, service } = ownFail
        harness.authority.setFailAllWrites(true)
        const outcome = await service.groups
          .claimTab(
            {
              kind: 'tab',
              hostId: LOCAL_HOST,
              workspaceKey: LOCAL_WS,
              tabId: harness.seedTabs.localTab2.tabId
            },
            'new-window',
            { cause: 'user' }
          )
          .then(
            (value) => ({ status: 'fulfilled' as const, value }),
            (reason) => ({ status: 'rejected' as const, reason })
          )
        expect(outcome.status).toBe('rejected')
        expect(harness.readDiskState().workspaceSession.tabGroups?.[LOCAL_WS]?.length ?? 0).toBe(1)
        expect(
          harness.store.getWorkspaceSession(LOCAL_HOST).tabGroups?.[LOCAL_WS]?.length ?? 0
        ).toBe(1)
        // Pre-existing one-at-a-time behavior in window-group-commit.ts: onApplied commits ownership before disk ack.
        expect(service.groups.isSplitWorkspace(ws)).toBe(true)
        expect(holders.get(ptyId)).not.toBe(MAIN_WINDOW_KEY)
      } finally {
        ownFail.unsubCommit()
      }
    } finally {
      errSpy.mockRestore()
      warnSpy.mockRestore()
    }
  })

  it('matches one-at-a-time execution for PTY bind then unbind in one batch with failure (published ptyGeneration divergence)', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const seq = await createAdversarialHarness()
      const batched = await createAdversarialHarness()
      const { tabId, leafId } = seq.seedTabs.localTab1

      seq.authority.setFailAllWrites(true)
      batched.authority.setFailAllWrites(true)

      await seq.store
        .persistPtyBinding(
          { worktreeId: LOCAL_WS, tabId, leafId, ptyId: 'pty-1', mayCreate: false },
          LOCAL_HOST
        )
        .catch(() => {})
      await seq.store
        .retirePtyBinding({ worktreeId: LOCAL_WS, tabId, leafId, ptyId: 'pty-1' }, LOCAL_HOST)
        .catch(() => {})

      const [bindRes, unbindRes] = await Promise.allSettled([
        batched.store.persistPtyBinding(
          { worktreeId: LOCAL_WS, tabId, leafId, ptyId: 'pty-1', mayCreate: false },
          LOCAL_HOST
        ),
        batched.store.retirePtyBinding(
          { worktreeId: LOCAL_WS, tabId, leafId, ptyId: 'pty-1' },
          LOCAL_HOST
        )
      ])

      expect(bindRes.status).toBe('rejected')
      expect(unbindRes.status).toBe('rejected')
      expect(batched.store.getPtyBindingGeneration(LOCAL_HOST, leafId)).toBe(
        seq.store.getPtyBindingGeneration(LOCAL_HOST, leafId)
      )
      expect(snapshotAll(batched)).toEqual(snapshotAll(seq))
    } finally {
      errSpy.mockRestore()
    }
  })

  it('unwinds rename + PTY bind cleanly when followed by solo-barrier PTY unbind after a failed write', async () => {
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const harness = await createAdversarialHarness()
      const { tabId, leafId } = harness.seedTabs.localTab1
      const before = snapshotAll(harness)

      harness.authority.failNextWrite()
      const [renameRes, bindRes, unbindRes] = await Promise.allSettled([
        harness.store.applyLayoutCommand(
          { type: 'renameTab', workspace: LOCAL_WS, tabId, kind: 'custom', title: 'before-bind' },
          [LOCAL_HOST]
        ),
        harness.store.persistPtyBinding(
          { worktreeId: LOCAL_WS, tabId, leafId, ptyId: 'pty-2', mayCreate: false },
          LOCAL_HOST
        ),
        harness.store.retirePtyBinding(
          { worktreeId: LOCAL_WS, tabId, leafId, ptyId: 'pty-2' },
          LOCAL_HOST
        )
      ])
      expect(renameRes.status).toBe('rejected')
      expect(bindRes.status).toBe('rejected')
      // retirePtyBinding is a solo barrier: it runs after batch 1 rolls back and succeeds as already unbound.
      expect(unbindRes.status).toBe('fulfilled')
      expect(snapshotAll(harness).memoryLocal).toEqual(before.memoryLocal)
      expect(snapshotAll(harness).diskLocal).toEqual(before.diskLocal)
      expect(
        harness.frames.layouts.get(LOCAL_WS)?.tabs.find((t) => t.id === tabId)?.customTitle
      ).toBeNull()
    } finally {
      errSpy.mockRestore()
    }
  })
})
