import { afterEach, describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import { createUiOfficeActions } from './ui-slice-office-actions'
import {
  canGoBackWorktreeHistory,
  findNextLiveWorktreeHistoryIndex,
  setWorktreeNavViewActivator,
  type WorktreeNavHistoryEntry
} from './workspace-navigation-history'
import type { UISliceGet, UISliceSet } from './ui-slice-contract'

const officeEntry = (officeId: string): WorktreeNavHistoryEntry => ({ kind: 'office', officeId })

/** Office actions over a history whose cursor sits on `index`, with the office page in front. */
function harness(history: WorktreeNavHistoryEntry[], index: number, previousView: string) {
  const fields: Record<string, unknown> = {
    activeView: 'office',
    activeOfficeId: 'office-a',
    previousViewBeforeOffice: previousView,
    worktreeNavHistory: history,
    worktreeNavHistoryIndex: index,
    isNavigatingHistory: false,
    folderWorkspaces: [],
    worktreesByRepo: {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: closing reads only these fields.
  let state = fields as unknown as AppState
  const set: UISliceSet = (
    partial: AppState | Partial<AppState> | ((s: AppState) => AppState | Partial<AppState>)
  ) => {
    state = { ...state, ...(typeof partial === 'function' ? partial(state) : partial) }
  }
  const get: UISliceGet = () => state
  const actions = createUiOfficeActions(set, get)
  // Replaying a page entry shows that page, as the app's registered activator does.
  setWorktreeNavViewActivator((entry) => {
    set({
      activeView: typeof entry === 'string' ? entry : entry.kind === 'office' ? 'office' : 'tasks'
    })
  })
  return { actions, state: () => state }
}

afterEach(() => setWorktreeNavViewActivator(null))

describe('closing the office page', () => {
  it('returns to the entry before the office', () => {
    const h = harness(['tasks', officeEntry('office-a')], 1, 'terminal')
    h.actions.closeOfficePage?.()
    expect(h.state().activeView).toBe('tasks')
    expect(h.state().worktreeNavHistoryIndex).toBe(0)
  })

  it('moves the cursor with the page when the office it closes was the first entry', () => {
    // Office A, then Tasks, then Office B; Back twice reaches Office A, whose return view is Tasks.
    const h = harness([officeEntry('office-a'), 'tasks', officeEntry('office-b')], 0, 'tasks')
    h.actions.closeOfficePage?.()
    expect(h.state().activeView).toBe('tasks')
    // Forward now advances to Office B rather than showing Tasks again.
    expect(h.state().worktreeNavHistoryIndex).toBe(1)
  })

  it('shows the saved return view when history holds only offices', () => {
    const h = harness([officeEntry('office-a')], 0, 'terminal')
    h.actions.closeOfficePage?.()
    expect(h.state().activeView).toBe('terminal')
    expect(h.state().worktreeNavHistoryIndex).toBe(-1)
  })

  it('keeps Back and Forward with the return view when closing an office among offices', () => {
    // Offices A, B and C opened from the terminal; Back reached B, which is then closed.
    const history = [officeEntry('office-a'), officeEntry('office-b'), officeEntry('office-c')]
    const h = harness(history, 1, 'terminal')
    h.actions.closeOfficePage?.()

    expect(h.state().activeView).toBe('terminal')
    // The terminal sits before the offices: nothing is behind it, and Forward reopens Office A.
    expect(canGoBackWorktreeHistory(h.state())).toBe(false)
    expect(h.state().worktreeNavHistory[findNextLiveWorktreeHistoryIndex(h.state()) ?? -1]).toEqual(
      officeEntry('office-a')
    )
  })
})
