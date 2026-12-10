import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { rowShareRef } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import { isTerminalLeafId } from '../../../../shared/workspace-layout/stable-pane-id'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import {
  closeTestStores,
  createStore,
  readPersistedStateJson,
  testState
} from '../../persistence-test-harness'
import {
  fleet,
  key
} from '../../terminal-topology/pane-admission/pane-admission-slice.test-fixture'

/** t3 rewritten with legacy pane ids, which the Store re-mints on write. */
function withLegacyPanes(session: WorkspaceSessionState): WorkspaceSessionState {
  return {
    ...session,
    terminalLayoutsByTabId: {
      ...session.terminalLayoutsByTabId,
      t3: {
        root: {
          type: 'split',
          direction: 'vertical',
          ratio: 0.5,
          first: { type: 'leaf', leafId: 'pane:1' },
          second: { type: 'leaf', leafId: 'pane:2' }
        },
        activeLeafId: 'pane:2',
        expandedLeafId: null,
        ptyIdsByLeafId: { 'pane:1': 'pty-a', 'pane:2': 'pty-b' }
      }
    }
  }
}

describe('a scoped write whose panes the Store re-mints', () => {
  beforeEach(() => {
    testState.dir = mkdtempSync(join(tmpdir(), 'orca-scoped-pane-normalization-'))
  })
  afterEach(async () => {
    await closeTestStores()
    rmSync(testState.dir, { recursive: true, force: true })
  })

  it('stays scoped to the written workspace and saves the re-minted layout', () => {
    const store = createStore()
    store.setWorkspaceSession(fleet())
    const reported: unknown[] = []
    store.onWorkspaceSessionWritten((hostId, workspaces, refs) =>
      reported.push({ hostId, workspaces: workspaces && [...workspaces], refs: refs && [...refs] })
    )

    store.setWorkspaceSession(withLegacyPanes(store.getWorkspaceSession()), undefined, {
      workspaces: new Set([key(3)]),
      refs: new Set([rowShareRef('t3')])
    })

    const live = store.getWorkspaceSession()
    const leafIds = collectLayoutLeafIdsInOrder(live.terminalLayoutsByTabId.t3?.root)
    expect(leafIds).toHaveLength(2)
    expect(leafIds.every(isTerminalLeafId)).toBe(true)
    expect(reported).toEqual([{ hostId: 'local', workspaces: [key(3)], refs: [rowShareRef('t3')] }])

    store.flushOrThrow()
    expect(JSON.parse(readPersistedStateJson()).workspaceSession).toEqual(
      JSON.parse(JSON.stringify(live))
    )
  })
})
