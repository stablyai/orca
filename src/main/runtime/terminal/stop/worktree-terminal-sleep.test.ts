import { describe, expect, it } from 'vitest'
import type { RuntimeClientEvent } from '../../../../shared/remote-runtime/session-graph/runtime-client-events'
import {
  REPO,
  setupLayoutOwnerRuntime,
  WORKTREE_ID
} from '../layout/orca-runtime-layout-owner-start-fixture'
import { withBoundPane } from '../layout/bind-first-pane.test-fixture'

const OTHER_WORKTREE_ID = 'repo-1::/workspace-other'

const TAB_ATTACHED_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_ATTACHED_1 = '11111111-1111-4111-8111-222222222222'
const TAB_SAVED_1 = '22222222-2222-4222-8222-111111111111'
const LEAF_SAVED_1 = '22222222-2222-4222-8222-222222222222'
const TAB_CLOSED_1 = '33333333-3333-4333-8333-111111111111'
const LEAF_CLOSED_1 = '33333333-3333-4333-8333-222222222222'
const TAB_ATTACHED_2 = '44444444-4444-4444-8444-111111111111'
const LEAF_ATTACHED_2 = '44444444-4444-4444-8444-222222222222'

const ATTACHED_PTY_1 = `${WORKTREE_ID}@@attached-1`
const SAVED_PTY_1 = `${WORKTREE_ID}@@saved-1`
const ORPHAN_PTY_1 = `${WORKTREE_ID}@@orphan-1`
const ATTACHED_PTY_2 = `${OTHER_WORKTREE_ID}@@attached-2`
const ORPHAN_PTY_2 = `${OTHER_WORKTREE_ID}@@orphan-2`

describe('sleepTerminalsForWorktree orphaned PTY cleanup', () => {
  it('closes orphaned PTYs for the sleeping worktree without keeping history while leaving saved tabs wakeable and other worktrees untouched', async () => {
    const { runtime, store, session } = setupLayoutOwnerRuntime()
    Object.assign(store, {
      getWorkspaceSessionHostIds: () => ['local'],
      getWorktreeMeta: () => undefined,
      getAllWorktreeMeta: () => ({})
    })

    const resolved1 = {
      id: WORKTREE_ID,
      repoId: REPO.id,
      path: '/workspace',
      branch: 'main',
      isMainWorktree: true,
      isArchived: false,
      connectionId: null
    }
    const resolved2 = {
      id: OTHER_WORKTREE_ID,
      repoId: REPO.id,
      path: '/workspace-other',
      branch: 'other',
      isMainWorktree: false,
      isArchived: false,
      connectionId: null
    }
    Object.assign(runtime, {
      resolveWorkspaceSelector: async (selector: string) => {
        if (selector === `id:${WORKTREE_ID}`) {
          return resolved1
        }
        if (selector === `id:${OTHER_WORKTREE_ID}`) {
          return resolved2
        }
        throw new Error(`unexpected selector: ${selector}`)
      },
      getResolvedWorktreeMap: async () =>
        new Map([
          [WORKTREE_ID, resolved1],
          [OTHER_WORKTREE_ID, resolved2]
        ])
    })

    const livePtyIds = new Set([
      ATTACHED_PTY_1,
      SAVED_PTY_1,
      ORPHAN_PTY_1,
      ATTACHED_PTY_2,
      ORPHAN_PTY_2
    ])
    const stopCalls = new Map<string, { keepHistory?: boolean }>()

    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      listProcesses: async () =>
        [...livePtyIds].map((id) => ({
          id,
          cwd: id.startsWith(OTHER_WORKTREE_ID) ? resolved2.path : resolved1.path,
          title: 'zsh'
        })),
      listProcessesWithHostScope: async () => ({
        processes: [...livePtyIds].map((id) => ({
          id,
          cwd: id.startsWith(OTHER_WORKTREE_ID) ? resolved2.path : resolved1.path,
          title: 'zsh'
        })),
        hostIds: ['local']
      }),
      stopAndWait: async (ptyId, opts) => {
        stopCalls.set(ptyId, { keepHistory: opts?.keepHistory })
        livePtyIds.delete(ptyId)
        await runtime.onPtyExit(ptyId, 0)
        return true
      }
    })

    let nextSession = withBoundPane(session(), {
      worktreeId: WORKTREE_ID,
      tabId: TAB_ATTACHED_1,
      leafId: LEAF_ATTACHED_1,
      ptyId: ATTACHED_PTY_1
    })
    nextSession = withBoundPane(nextSession, {
      worktreeId: WORKTREE_ID,
      tabId: TAB_SAVED_1,
      leafId: LEAF_SAVED_1,
      ptyId: SAVED_PTY_1
    })
    nextSession = withBoundPane(nextSession, {
      worktreeId: OTHER_WORKTREE_ID,
      tabId: TAB_ATTACHED_2,
      leafId: LEAF_ATTACHED_2,
      ptyId: ATTACHED_PTY_2
    })
    store.setWorkspaceSession(nextSession)

    runtime.registerPty(ATTACHED_PTY_1, WORKTREE_ID, null, {
      tabId: TAB_ATTACHED_1,
      leafId: LEAF_ATTACHED_1
    })
    runtime.registerPty(SAVED_PTY_1, WORKTREE_ID, null, {
      tabId: TAB_SAVED_1,
      leafId: LEAF_SAVED_1
    })
    runtime.registerPty(ORPHAN_PTY_1, WORKTREE_ID, null, {
      tabId: TAB_CLOSED_1,
      leafId: LEAF_CLOSED_1
    })
    runtime.registerPty(ATTACHED_PTY_2, OTHER_WORKTREE_ID, null, {
      tabId: TAB_ATTACHED_2,
      leafId: LEAF_ATTACHED_2
    })
    runtime.registerPty(ORPHAN_PTY_2, OTHER_WORKTREE_ID, null)

    runtime.attachWindow(1)
    const graph = {
      tabs: [
        {
          tabId: TAB_ATTACHED_1,
          worktreeId: WORKTREE_ID,
          title: 'Terminal 1',
          active: true,
          activeLeafId: LEAF_ATTACHED_1,
          layout: { type: 'leaf' as const, leafId: LEAF_ATTACHED_1 }
        },
        {
          tabId: TAB_ATTACHED_2,
          worktreeId: OTHER_WORKTREE_ID,
          title: 'Terminal 2',
          active: false,
          activeLeafId: LEAF_ATTACHED_2,
          layout: { type: 'leaf' as const, leafId: LEAF_ATTACHED_2 }
        }
      ],
      leaves: [
        {
          tabId: TAB_ATTACHED_1,
          leafId: LEAF_ATTACHED_1,
          paneRuntimeId: 1,
          worktreeId: WORKTREE_ID,
          ptyId: ATTACHED_PTY_1,
          focused: true
        },
        {
          tabId: TAB_ATTACHED_2,
          leafId: LEAF_ATTACHED_2,
          paneRuntimeId: 2,
          worktreeId: OTHER_WORKTREE_ID,
          ptyId: ATTACHED_PTY_2,
          focused: false
        }
      ]
    }
    await runtime.syncWindowGraph(1, graph)
    await runtime.syncWindowGraph(1, graph)

    const beforeWt1 = await runtime.listTerminals(`id:${WORKTREE_ID}`, 20, {
      requireFreshPtyLiveness: true
    })
    expect(
      beforeWt1.terminals.find((terminal) => terminal.ptyId === ATTACHED_PTY_1)?.orphaned
    ).toBe(false)
    expect(beforeWt1.terminals.find((terminal) => terminal.ptyId === ORPHAN_PTY_1)?.orphaned).toBe(
      true
    )

    const sleepEvents: Extract<RuntimeClientEvent, { type: 'worktreeTerminalSleepState' }>[] = []
    const unsubscribe = runtime.onClientEvent((event) => {
      if (event.type === 'worktreeTerminalSleepState') {
        sleepEvents.push(event)
      }
    })

    try {
      const sleepResult = await runtime.sleepTerminalsForWorktree(`id:${WORKTREE_ID}`)

      expect(sleepResult).toEqual({
        stopped: 3,
        stoppedPtyIds: [ATTACHED_PTY_1, ORPHAN_PTY_1, SAVED_PTY_1].sort(),
        livePtyIds: [ATTACHED_PTY_1, ORPHAN_PTY_1, SAVED_PTY_1].sort(),
        postStopVerified: true
      })

      expect(stopCalls.get(ATTACHED_PTY_1)).toEqual({ keepHistory: true })
      expect(stopCalls.get(SAVED_PTY_1)).toEqual({ keepHistory: true })
      expect(stopCalls.get(ORPHAN_PTY_1)).toEqual({ keepHistory: false })
      expect(runtime.startStatusOf(`${TAB_CLOSED_1}:${LEAF_CLOSED_1}`)).toBeNull()
      for (const event of sleepEvents) {
        expect(event.ptyIds).not.toContain(ORPHAN_PTY_1)
      }

      expect(stopCalls.has(ATTACHED_PTY_2)).toBe(false)
      expect(stopCalls.has(ORPHAN_PTY_2)).toBe(false)
      expect([...livePtyIds].sort()).toEqual([ATTACHED_PTY_2, ORPHAN_PTY_2].sort())

      const afterWt2 = await runtime.listTerminals(`id:${OTHER_WORKTREE_ID}`, 20, {
        requireFreshPtyLiveness: true
      })
      expect(afterWt2.terminals.map((terminal) => terminal.ptyId).sort()).toEqual(
        [ATTACHED_PTY_2, ORPHAN_PTY_2].sort()
      )
      expect(afterWt2.terminals.find((terminal) => terminal.ptyId === ORPHAN_PTY_2)?.orphaned).toBe(
        true
      )
    } finally {
      unsubscribe()
    }
  })
})
