import { beforeEach, expect, it, vi } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { TerminalOrphanRecoveryCall } from './adoption/web-session-terminal-orphan-recovery-adoption'
import type { TerminalOrphanRecoveryState } from './surfaces/web-session-terminal-orphan-recovery-surface'
import { recoverWebSessionTerminalOrphansBeforeApply } from './web-session-terminal-orphan-recovery'

const WORKTREE_ID = 'repo::/worktree'
const HOST_TAB_ID = 'host-tab'
const MIRROR_TAB_ID = `web-terminal-${HOST_TAB_ID}`
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const CLOSED = [{ parentTabId: HOST_TAB_ID, reason: 'user' as const }]

// Evidence is remembered per environment, so each case pairs with its own.
let environmentId = ''
let caseNumber = 0
beforeEach(() => {
  caseNumber += 1
  environmentId = `closed-tab-host-${caseNumber}`
})

/** A mirror whose agent finished: its pane names no terminal the host could retire. */
const state: TerminalOrphanRecoveryState = {
  tabsByWorktree: {
    [WORKTREE_ID]: [
      {
        id: MIRROR_TAB_ID,
        ptyId: null,
        worktreeId: WORKTREE_ID,
        title: 'Codex',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
  },
  terminalLayoutsByTabId: {
    [MIRROR_TAB_ID]: {
      root: { type: 'leaf', leafId: LEAF_ID },
      activeLeafId: LEAF_ID,
      expandedLeafId: null,
      ptyIdsByLeafId: {}
    }
  },
  activeTabIdByWorktree: { [WORKTREE_ID]: MIRROR_TAB_ID },
  activeGroupIdByWorktree: {}
}

const hostHasNoPane = vi.fn<TerminalOrphanRecoveryCall>(async () => ({
  id: 'resolve',
  ok: false,
  error: { code: 'terminal_not_found', message: 'terminal_not_found' }
}))

const frame = (
  snapshotVersion: number,
  fields: Partial<RuntimeMobileSessionTabsResult> = {}
): RuntimeMobileSessionTabsResult => ({
  worktree: WORKTREE_ID,
  publicationEpoch: 'host-epoch',
  snapshotVersion,
  activeGroupId: null,
  activeTabId: null,
  activeTabType: null,
  tabs: [],
  ...fields
})

async function recoveredTabIds(next: RuntimeMobileSessionTabsResult): Promise<string[]> {
  const recovered = await recoverWebSessionTerminalOrphansBeforeApply(state, next, environmentId, {
    call: hostHasNoPane
  })
  return (recovered?.tabs ?? []).flatMap((tab) =>
    tab.type === 'terminal' ? [tab.parentTabId] : []
  )
}

// #40683: a quiet workspace sends no second frame, so this one must be enough.
it('retires a mirror on the one frame that records its tab closed', async () => {
  expect(await recoveredTabIds(frame(1, { closedTerminalSurfaces: CLOSED }))).toEqual([])
})

it('retires a mirror from a record an earlier delta frame carried', async () => {
  await recoverWebSessionTerminalOrphansBeforeApply(
    { ...state, tabsByWorktree: {} },
    frame(1, { closedTerminalSurfaces: CLOSED }),
    environmentId,
    { call: hostHasNoPane }
  )
  expect(await recoveredTabIds(frame(2, { closedTerminalSurfaces: [] }))).toEqual([])
})

it('keeps a mirror the frame omits but records nothing about', async () => {
  const other = [{ parentTabId: 'another-tab', reason: 'user' as const }]
  expect(await recoveredTabIds(frame(1, { closedTerminalSurfaces: other }))).toEqual([HOST_TAB_ID])
})

it('keeps a tab the frame lists, whatever its closed record says', async () => {
  const listed = frame(1, {
    closedTerminalSurfaces: CLOSED,
    tabs: [
      {
        type: 'terminal',
        id: `${HOST_TAB_ID}::${LEAF_ID}`,
        parentTabId: HOST_TAB_ID,
        leafId: LEAF_ID,
        title: 'Codex',
        isActive: true,
        status: 'pending-handle',
        terminal: null
      }
    ]
  })
  expect(await recoveredTabIds(listed)).toEqual([HOST_TAB_ID])
})

// The stream and the global feed can deliver one frame together; a resubscribe sends it again later.
it('counts one frame delivered twice at once as one absence, and a later replay as another', async () => {
  const together = await Promise.all([recoveredTabIds(frame(1)), recoveredTabIds(frame(1))])
  expect(together.flat()).toEqual([HOST_TAB_ID])
  expect(await recoveredTabIds(frame(1))).toEqual([])
})
