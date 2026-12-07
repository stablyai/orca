import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '../../slices/worktrees/worktree.test-fixture'
import type { TerminalTab } from '../../../../../shared/workspace-layout/terminal-tab-types'

const WT_1 = 'repo-1::/work/wt-1'
const WT_2 = 'repo-1::/work/wt-2'
const LEAF_1 = '11111111-1111-4111-8111-111111111111'
const LEAF_SAVED = '22222222-2222-4222-8222-222222222222'
const LEAF_2 = '33333333-3333-4333-8333-333333333333'

const ATTACHED_PTY_1 = `${WT_1}@@attached-1`
const SAVED_PTY_1 = `${WT_1}@@saved-1`
const ORPHAN_PTY_1 = `${WT_1}@@orphan-1`
const ATTACHED_PTY_2 = `${WT_2}@@attached-2`
const ORPHAN_PTY_2 = `${WT_2}@@orphan-2`

function makeTab(
  worktreeId: string,
  id: string,
  ptyId: string | null,
  sortOrder: number
): TerminalTab {
  return {
    id,
    ptyId,
    worktreeId,
    title: 'zsh',
    customTitle: null,
    color: null,
    sortOrder,
    createdAt: 1,
    generation: 0
  }
}

describe('shutdownWorktreeTerminals orphaned PTY cleanup', () => {
  beforeEach(() => {
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    useAppStore.setState(useAppStore.getInitialState(), true)
  })

  it('closes detached orphaned PTYs for the sleeping worktree while preserving saved tabs and other worktrees', async () => {
    const tab1 = makeTab(WT_1, 'tab-1', ATTACHED_PTY_1, 0)
    const tabSaved = makeTab(WT_1, 'tab-saved', SAVED_PTY_1, 1)
    const tab2 = makeTab(WT_2, 'tab-2', ATTACHED_PTY_2, 0)

    useAppStore.setState({
      worktreesByRepo: {
        'repo-1': [
          makeWorktree({ id: WT_1, repoId: 'repo-1', path: '/work/wt-1', hostId: 'local' }),
          makeWorktree({ id: WT_2, repoId: 'repo-1', path: '/work/wt-2', hostId: 'local' })
        ]
      },
      tabsByWorktree: {
        [WT_1]: [tab1, tabSaved],
        [WT_2]: [tab2]
      },
      terminalLayoutsByTabId: {
        [tab1.id]: {
          root: { type: 'leaf', leafId: LEAF_1 },
          activeLeafId: LEAF_1,
          expandedLeafId: null,
          ptyIdsByLeafId: { [LEAF_1]: ATTACHED_PTY_1 }
        },
        [tabSaved.id]: {
          root: { type: 'leaf', leafId: LEAF_SAVED },
          activeLeafId: LEAF_SAVED,
          expandedLeafId: null,
          ptyIdsByLeafId: { [LEAF_SAVED]: SAVED_PTY_1 }
        },
        [tab2.id]: {
          root: { type: 'leaf', leafId: LEAF_2 },
          activeLeafId: LEAF_2,
          expandedLeafId: null,
          ptyIdsByLeafId: { [LEAF_2]: ATTACHED_PTY_2 }
        }
      },
      ptyIdsByTabId: {
        [tab1.id]: [ATTACHED_PTY_1],
        [tabSaved.id]: [],
        [tab2.id]: [ATTACHED_PTY_2]
      }
    })

    const kill = vi.fn(async () => undefined)
    const runtimeCall = vi.fn(
      async (request: { method: string; params?: { worktree?: string } }) => {
        if (request.method !== 'terminal.list') {
          return { ok: false, error: { code: 'method_not_found', message: 'unexpected' } }
        }
        return {
          ok: true,
          result: {
            hostScope: { hostIds: ['local'], omittedHostIds: [] },
            totalCount: 5,
            truncated: false,
            terminals: [
              {
                handle: 'term_1',
                ptyId: ATTACHED_PTY_1,
                incarnationId: 'inc-1',
                orphaned: false,
                worktreeId: WT_1,
                tabId: tab1.id,
                leafId: LEAF_1,
                connected: true
              },
              {
                handle: 'term_saved_1',
                ptyId: SAVED_PTY_1,
                incarnationId: 'inc-saved-1',
                orphaned: true,
                worktreeId: WT_1,
                tabId: `pty:${SAVED_PTY_1}`,
                leafId: `pty:${SAVED_PTY_1}`,
                connected: true
              },
              {
                handle: 'term_orphan_1',
                ptyId: ORPHAN_PTY_1,
                incarnationId: 'inc-orphan-1',
                orphaned: true,
                worktreeId: WT_1,
                tabId: `pty:${ORPHAN_PTY_1}`,
                leafId: `pty:${ORPHAN_PTY_1}`,
                connected: true
              },
              {
                handle: 'term_2',
                ptyId: ATTACHED_PTY_2,
                incarnationId: 'inc-2',
                orphaned: false,
                worktreeId: WT_2,
                tabId: tab2.id,
                leafId: LEAF_2,
                connected: true
              },
              {
                handle: 'term_orphan_2',
                ptyId: ORPHAN_PTY_2,
                incarnationId: 'inc-orphan-2',
                orphaned: true,
                worktreeId: WT_2,
                tabId: `pty:${ORPHAN_PTY_2}`,
                leafId: `pty:${ORPHAN_PTY_2}`,
                connected: true
              }
            ]
          }
        }
      }
    )

    vi.stubGlobal('window', {
      api: {
        pty: { kill },
        runtime: { call: runtimeCall }
      }
    })

    await useAppStore.getState().shutdownWorktreeTerminals(WT_1, { keepIdentifiers: true })

    expect(kill.mock.calls).toEqual(
      expect.arrayContaining([
        [ATTACHED_PTY_1, { keepHistory: true }],
        [SAVED_PTY_1, { keepHistory: true }],
        [ORPHAN_PTY_1, { keepHistory: false }]
      ])
    )
    expect(kill).toHaveBeenCalledTimes(3)
    expect(useAppStore.getState().ptyIdsByTabId[tab1.id]).toEqual([])
    expect(useAppStore.getState().ptyIdsByTabId[tab2.id]).toEqual([ATTACHED_PTY_2])
  })
})
