import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../shared/window-ownership/window-claims'
import type { PublishedWorkspaceLayout } from '../../../../shared/workspace-layout/published-layout/workspace-layout-published'
import type { WorkspaceLayoutStreamEvent } from '../../../../shared/workspace-layout/published-layout/workspace-layout-stream-frames'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { WorkspaceLayoutStream } from './workspace-layout-stream'

const WS_ID = 'repo-a::/work/wt-1'
const TAB_ID = 'browser-ws-1'
const PAGE_ID = 'browser-page-1'
const MOVED_URL = 'http://127.0.0.1:41234/step/2'

describe('WorkspaceLayoutStream desktop-window browser hydration', () => {
  it('attaches browserTabStates and browserPagesByWorkspace on ownership transfer for desktop windows', () => {
    const owners = new Map([[workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_ID), MAIN_WINDOW_KEY]])
    const session: WorkspaceSessionState = {
      activeRepoId: 'repo-a',
      activeWorktreeId: WS_ID,
      activeTabId: null,
      tabsByWorktree: {},
      terminalLayoutsByTabId: {},
      browserTabsByWorktree: {
        [WS_ID]: [
          {
            id: TAB_ID,
            worktreeId: WS_ID,
            url: MOVED_URL,
            title: 'Step 2',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 1,
            activePageId: PAGE_ID,
            pageIds: [PAGE_ID]
          }
        ]
      },
      browserPagesByWorkspace: {
        [TAB_ID]: [
          {
            id: PAGE_ID,
            workspaceId: TAB_ID,
            worktreeId: WS_ID,
            url: MOVED_URL,
            title: 'Step 2',
            loading: false,
            faviconUrl: null,
            canGoBack: false,
            canGoForward: false,
            loadError: null,
            createdAt: 1
          }
        ]
      },
      unifiedTabs: {
        [WS_ID]: [
          {
            id: 'utab-browser-1',
            entityId: TAB_ID,
            groupId: 'group-1',
            worktreeId: WS_ID,
            contentType: 'browser',
            label: 'Step 2',
            customLabel: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      },
      tabGroups: {
        [WS_ID]: [
          {
            id: 'group-1',
            worktreeId: WS_ID,
            activeTabId: 'utab-browser-1',
            tabOrder: ['utab-browser-1']
          }
        ]
      }
    }

    const stream = new WorkspaceLayoutStream({
      store: () => ({
        getWorkspaceSession: () => session,
        getWorkspaceSessionHostIds: () => [LOCAL_EXECUTION_HOST_ID],
        onWorkspaceSessionWritten: () => () => {},
        onWorkspaceSessionOperationEnded: () => () => {}
      }),
      homeHostId: () => LOCAL_EXECUTION_HOST_ID,
      liveTitle: () => null
    })

    const popoutEvents: WorkspaceLayoutStreamEvent[] = []
    const popoutSub = stream.subscribeForWindow({
      windowKey: 'win-popout',
      shareOf: (key) =>
        (owners.get(workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, key)) ?? MAIN_WINDOW_KEY) ===
        'win-popout'
          ? { kind: 'all' }
          : { kind: 'none' },
      onEvent: (event) => popoutEvents.push(event)
    })

    expect(popoutSub.snapshot).toEqual([])
    owners.set(workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_ID), 'win-popout')
    stream.publishOwnerChange([workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, WS_ID)])
    popoutSub.unsubscribe()

    let transferredLayout: PublishedWorkspaceLayout | undefined
    for (const event of popoutEvents) {
      if (event.type === 'workspace' && event.key === WS_ID) {
        transferredLayout = event.layout
      } else if (event.type === 'records') {
        const entry = event.workspaces.find((change) => change.key === WS_ID)
        if (entry?.change === 'layout') {
          transferredLayout = entry.layout
        }
      }
    }
    expect(transferredLayout?.browserTabStates?.[TAB_ID]?.url).toBe(MOVED_URL)
    expect(transferredLayout?.browserPagesByWorkspace?.[TAB_ID]?.[0]).toMatchObject({
      id: PAGE_ID,
      url: MOVED_URL
    })
  })
})
