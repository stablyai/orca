import { afterEach, describe, expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import { workspaceIdentityOf } from '../../../../shared/window-ownership/window-claims'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import { makeBrowserTab } from '@/store/slices/browser/browser-tab.test-fixture'
import { setFrameDrawnServerWorkspaces } from '../web-session-tabs-sync/frame-drawn/frame-drawn-server-workspace-set'
import { applyMovedInSessionRehydration } from './window-ownership-move-in-apply'

const ENV_ID = 'env-paired'
const WS_KEY = 'repo-rt::/remote/ws'

afterEach(() => setFrameDrawnServerWorkspaces(ENV_ID, new Set()))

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
      session: {
        ...getDefaultWorkspaceSession(),
        activeWorktreeId: WS_KEY,
        browserTabsByWorktree: { [WS_KEY]: [tab] }
      }
    })

    expect(store.getState().browserTabsByWorktree[WS_KEY]?.map((t) => t.id)).toEqual(['bw-client'])
  })
})
