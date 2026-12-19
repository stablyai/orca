// Batched chat placement must resolve empty split groups main holds outside the saved layout.
import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  asLoaded,
  build,
  testContext,
  WS
} from '../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { loadWorkspaceLayoutWithoutReport } from '../../../../shared/workspace-layout/persistence/workspace-layout-load'
import { nameBasedLoadContext } from '../../../../shared/workspace-layout/persistence/workspace-layout-minted-ids'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  heldLayoutLoadContext,
  type PartitionHeldLayout
} from '../../loading-store/workspace-sessions/held-layouts'
import { chatTabLayoutCommand } from '../../../runtime/session-tabs/chat/agent-session-tab-layout'
import { applyChatTabBatchToSession } from './chat-tab-batch-admission'
import { applyCommandToSession } from './terminal-pane-admission'

function load(session: WorkspaceSessionState, held?: PartitionHeldLayout) {
  return loadWorkspaceLayoutWithoutReport(LOCAL_EXECUTION_HOST_ID, session, {
    ...nameBasedLoadContext(),
    ...(held ? heldLayoutLoadContext(held) : {})
  })
}

describe('applyChatTabBatchToSession', () => {
  it('places a chat in the held empty group the creator named', () => {
    const { model } = build(testContext(), [
      {
        type: 'createTerminalTab',
        workspace: WS,
        tabId: 'terminal-1',
        leafId: '00000000-0000-4000-8000-000000000001'
      }
    ])
    const session = saveWorkspaceLayout(asLoaded(model))
    const sourceGroupId = model.workspaces[WS]!.groups[0]!.id
    const empty = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-batch',
        split: { besideGroupId: sourceGroupId, direction: 'right' }
      },
      {}
    )
    expect(empty.value.ok).toBe(true)

    const batch = applyChatTabBatchToSession(
      LOCAL_EXECUTION_HOST_ID,
      empty.session ?? session,
      [
        {
          worktreeId: WS,
          initialIds: {
            workspace: WS,
            tabIds: ['chat-batch'],
            leafIds: [],
            groupIds: ['empty-batch']
          },
          nextCommand: (workspace, activeGroupId) =>
            chatTabLayoutCommand(workspace, activeGroupId, WS, {
              open: {
                sessionId: 'chat-batch-session',
                agent: 'claude',
                tabId: 'chat-batch',
                placement: { groupId: 'empty-batch' }
              }
            })
        }
      ],
      empty.views
    )

    expect(batch.value).toEqual([])
    const workspace = load(batch.session ?? empty.session ?? session, batch.views ?? empty.views)
      .layout.workspaces[WS]
    expect(workspace?.groups.find((group) => group.id === 'empty-batch')?.tabOrder).toEqual([
      'chat-batch'
    ])
  })
})
