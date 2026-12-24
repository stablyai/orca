// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { isLocatedCodexPaneCurrent, locateCodexPane } from './codex-detached-pane-restart'
import type { AppState } from '@/store/types'

const LEAF_ID = '11111111-1111-4111-8111-111111111111'

function leafOnlyState(): AppState {
  const fixture = {
    tabsByWorktree: {
      'wt-a': [{ id: 'tab-1', worktreeId: 'wt-a', generation: 1, ptyId: null }]
    },
    ptyIdsByTabId: {},
    terminalLayoutsByTabId: {
      'tab-1': { ptyIdsByLeafId: { [LEAF_ID]: 'pty-replacement' } }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture supplies the pane lookup fields under test.
  return fixture as unknown as AppState
}

describe('detached Codex restart pane lookup', () => {
  it('locates and accepts a leaf-only replacement when the tab and PTY lists already cleared it', () => {
    const state = leafOnlyState()
    const located = locateCodexPane(state, 'pty-replacement')

    expect(located).toMatchObject({ worktreeId: 'wt-a', leafId: LEAF_ID })
    expect(located !== null && isLocatedCodexPaneCurrent(state, located, 'pty-replacement')).toBe(
      true
    )
  })
})
