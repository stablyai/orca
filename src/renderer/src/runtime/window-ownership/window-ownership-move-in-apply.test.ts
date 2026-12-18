import { afterEach, describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { makeBrowserTab } from '@/store/slices/browser/browser-tab.test-fixture'
import { makeOpenFile } from '@/store/slices/editor/types/open-file.test-fixture'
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

  it('carries an unsaved draft onto the editor file frames drew after a live move', () => {
    const file = makeOpenFile({
      id: 'editor-readme',
      worktreeId: WS_KEY,
      filePath: '/remote/ws/README.md'
    })
    const store = createTestStore()
    store.setState({ openFiles: [file] })

    rehydrateFrameDrawnWorkspace(store, {
      openFilesByWorktree: {
        [WS_KEY]: [
          {
            filePath: file.filePath,
            relativePath: 'README.md',
            worktreeId: WS_KEY,
            language: 'markdown',
            dirtyDraftContent: 'unsaved text'
          }
        ]
      }
    })

    expect(store.getState().editorDrafts['editor-readme']).toBe('unsaved text')
  })
})
