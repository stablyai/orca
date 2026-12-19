import { afterEach, describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { makeBrowserTab } from '@/store/slices/browser/browser-tab.test-fixture'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
import { editorBufferOf } from '@/store/slices/editor/buffers/editor-buffer-record'
import { setFrameDrawnServerWorkspaces } from '../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { applyMovedInSessionRehydration } from './window-ownership-move-in-apply'

const ENV_ID = 'env-paired'
const WS_KEY = 'repo-rt::/remote/ws'

afterEach(() => setFrameDrawnServerWorkspaces(ENV_ID, new Set()))

function rehydrateFrameDrawnWorkspace(
  store: ReturnType<typeof createTestStore>,
  session: Partial<WorkspaceSessionState>
): void {
  setFrameDrawnServerWorkspaces(ENV_ID, new Set([WS_KEY]))
  applyMovedInSessionRehydration({
    store,
    runtimeEnvironmentId: ENV_ID,
    snapshot: { claims: [], ownerByWorkspace: {} },
    entries: [
      {
        identity: workspaceIdentityOf(toRuntimeExecutionHostId(ENV_ID), WS_KEY),
        workspaceKey: WS_KEY
      }
    ],
    stillOwned: [WS_KEY],
    session: { ...getDefaultWorkspaceSession(), activeWorktreeId: WS_KEY, ...session }
  })
}

describe('applyMovedInSessionRehydration', () => {
  it('keeps the client-hosted browser tabs layout frames drew in a restored window', () => {
    const tab = makeBrowserTab({
      id: 'bw-client',
      worktreeId: WS_KEY,
      url: 'https://example.com/',
      clientHost: { browserHostClientId: 'desktop-1', pairedDeviceId: 'device-1', savedAt: 1 }
    })
    const store = createTestStore()
    store.setState({ browserTabsByWorktree: { [WS_KEY]: [tab] } })

    rehydrateFrameDrawnWorkspace(store, { browserTabsByWorktree: { [WS_KEY]: [tab] } })

    expect(store.getState().browserTabsByWorktree[WS_KEY]?.map((t) => t.id)).toEqual(['bw-client'])
  })

  it('restores a session-only unsaved draft with its disk baseline after a live move', () => {
    const store = createTestStore()
    // A diff view of the same file must not take the draft.
    store.setState({
      openFiles: [
        makeOpenFile({
          id: 'diff-readme',
          worktreeId: WS_KEY,
          filePath: '/remote/ws/README.md',
          mode: 'diff'
        })
      ]
    })

    rehydrateFrameDrawnWorkspace(store, {
      openFilesByWorktree: {
        [WS_KEY]: [
          {
            filePath: '/remote/ws/README.md',
            relativePath: 'README.md',
            worktreeId: WS_KEY,
            runtimeEnvironmentId: ENV_ID,
            language: 'markdown',
            dirtyDraftContent: 'unsaved text',
            lastKnownDiskSignature: 'disk-sig'
          }
        ]
      }
    })

    const state = store.getState()
    const edit = state.openFiles.find(
      (f) => f.mode === 'edit' && f.filePath === '/remote/ws/README.md'
    )
    expect(edit && state.editorDrafts[edit.id]).toBe('unsaved text')
    expect(edit && editorBufferOf(state, edit).lastKnownDiskSignature).toBe('disk-sig')
  })
})
