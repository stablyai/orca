import { afterEach, describe, expect, it, vi } from 'vitest'
import { createTestStore } from '@/store/testing/app-store-test-fixture'
import {
  build,
  testContext
} from '../../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { makePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { composeWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import {
  mainLayoutFrameSender,
  publishedLayoutsOf
} from '../testing/main-loaded-layout-frames.test-fixture'
import { openWorkspaceLayoutFrameSync } from './workspace-layout-frame-sync'

vi.mock('./runtime-layout-client', () => ({
  subscribeRuntimeLayout: () => ({ close: () => {} })
}))

const WORKSPACE = 'folder:release'
const WORKER_TAB = 'worker-tab'
const WORKER_PANE = makePaneKey(WORKER_TAB, '11111111-1111-4111-8111-111111111111')
const MANUAL_TAB = 'manual-tab'
const MANUAL_PANE = makePaneKey(MANUAL_TAB, '22222222-2222-4222-8222-222222222222')
const WORKSPACE_HOST_ID = composeWorktreeHostIdentity('local', WORKSPACE)

describe('agent state of a terminal tab main closed', () => {
  let sync: ReturnType<typeof openWorkspaceLayoutFrameSync> | undefined

  afterEach(() => sync?.close())

  it.each([true, false])(
    'retires only a confirmed close, whether or not the window draws the workspace (%s)',
    async (drawn) => {
      const store = createTestStore()
      const context = testContext()
      const { model } = build(context, [
        {
          type: 'createTerminalTab',
          workspace: WORKSPACE,
          tabId: WORKER_TAB,
          leafId: WORKER_PANE.split(':')[1]!,
          adopt: { ptyId: 'worker-pty', incarnationId: 'worker-incarnation' }
        },
        {
          type: 'createTerminalTab',
          workspace: WORKSPACE,
          tabId: MANUAL_TAB,
          leafId: MANUAL_PANE.split(':')[1]!
        }
      ])
      const sender = mainLayoutFrameSender()
      sync = openWorkspaceLayoutFrameSync(store, {
        target: { kind: 'local' },
        draws: () => (key) => drawn && key === WORKSPACE
      })
      sync.start()
      sync.receive(sender.snapshot(publishedLayoutsOf(model)))
      await Promise.resolve()
      const reportDone = (paneKey: string): void =>
        store
          .getState()
          .setAgentStatus(
            paneKey,
            { agentType: 'codex', state: 'done', prompt: 'Finished' },
            undefined,
            undefined,
            { worktreeId: WORKSPACE }
          )
      reportDone(WORKER_PANE)
      reportDone(MANUAL_PANE)
      store.setState({
        folderWorkspaces: [
          {
            id: 'release',
            projectGroupId: 'group-1',
            name: 'release',
            folderPath: '/workspace/release',
            linkedTask: null,
            comment: '',
            isArchived: false,
            isUnread: true,
            isPinned: false,
            sortOrder: 0,
            lastActivityAt: 0,
            createdAt: 0,
            updatedAt: 0
          }
        ],
        updateFolderWorkspace: vi.fn().mockResolvedValue(undefined),
        unreadAgentCompletionPanes: { [WORKER_PANE]: 'agent-completion' },
        workspaceUnreadRaisedByMarkers: { [WORKSPACE_HOST_ID]: true },
        sleepingAgentSessionsByPaneKey: {
          [WORKER_PANE]: {
            paneKey: WORKER_PANE,
            tabId: WORKER_TAB,
            worktreeId: WORKSPACE,
            agent: 'codex',
            providerSession: { key: 'session_id', id: 'worker-session' },
            prompt: 'Finished',
            state: 'done',
            capturedAt: 1,
            updatedAt: 1
          }
        }
      })

      // An omission main did not record as a close (a held or moving tab) keeps its agent state.
      const shown = publishedLayoutsOf(model)[WORKSPACE]!
      sync.receive(
        sender.records(WORKSPACE, {
          ...shown,
          groups: shown.groups.map((group) => ({ ...group, tabIds: [WORKER_TAB] })),
          tabs: shown.tabs.filter((tab) => tab.entityId === WORKER_TAB)
        })
      )
      await Promise.resolve()
      expect(store.getState().agentStatusByPaneKey.get(MANUAL_PANE)?.state).toBe('done')

      const closed = build(
        context,
        [{ type: 'closeTabs', workspace: WORKSPACE, tabIds: [WORKER_TAB], recordClose: 'user' }],
        model
      ).model
      sync.receive(sender.records(WORKSPACE, publishedLayoutsOf(closed)[WORKSPACE]!))
      await Promise.resolve()
      // The released worker's last report can land after its tab is gone.
      reportDone(WORKER_PANE)

      const state = store.getState()
      expect(state.tabsByWorktree[WORKSPACE]?.map((tab) => tab.id) ?? []).not.toContain(WORKER_TAB)
      expect(state.agentStatusByPaneKey.has(WORKER_PANE)).toBe(false)
      expect([...state.agentStatusByPaneKey.projection.tabKeys(WORKER_TAB)]).toEqual([])
      expect(state.agentStatusByPaneKey.get(MANUAL_PANE)?.state).toBe('done')
      expect(state.unreadAgentCompletionPanes[WORKER_PANE]).toBeUndefined()
      expect(state.sleepingAgentSessionsByPaneKey[WORKER_PANE]).toBeUndefined()
      expect(state.workspaceUnreadRaisedByMarkers[WORKSPACE_HOST_ID]).toBeUndefined()
      expect(state.folderWorkspaces[0]?.isUnread).toBe(false)
    }
  )
})
