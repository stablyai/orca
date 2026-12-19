// Queued chat placement must see empty split groups, which main holds only outside the saved layout.
import { describe, expect, it } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  asLoaded,
  build,
  testContext,
  WS
} from '../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { saveWorkspaceLayout } from '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import type { LayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { applyCommandToSession } from '../../../persistence/terminal-topology/pane-admission/terminal-pane-admission'
import type { ChatTabLayoutCommand } from './agent-session-tab-layout'
import { createRuntimeChatTabLayoutQueue } from './startup-chat-tab-batch'

const leafId = '00000000-0000-4000-8000-000000000001'

describe('createRuntimeChatTabLayoutQueue', () => {
  it('places a chat in the held empty split group the creator named', async () => {
    const commands: LayoutCommand[] = [
      { type: 'createTerminalTab', workspace: WS, tabId: 'terminal-1', leafId }
    ]
    const { model } = build(testContext(), commands)
    let session = saveWorkspaceLayout(asLoaded(model))
    const sourceGroupId = model.workspaces[WS]!.groups[0]!.id
    const empty = applyCommandToSession(
      LOCAL_EXECUTION_HOST_ID,
      session,
      {
        type: 'createEmptyGroup',
        workspace: WS,
        groupId: 'empty-1',
        split: { besideGroupId: sourceGroupId, direction: 'right' }
      },
      {}
    )
    expect(empty.value.ok).toBe(true)
    session = empty.session ?? session
    const views = empty.views
    expect(views?.[WS]?.emptyGroups?.map((group) => group.groupId)).toEqual(['empty-1'])

    let appliedCommand: ChatTabLayoutCommand | null = null
    const queue = createRuntimeChatTabLayoutQueue({
      store: () => ({ getHeldLayouts: () => views }),
      sessionOf: () => session,
      hostIdOf: () => LOCAL_EXECUTION_HOST_ID,
      hostIdsForTab: () => [LOCAL_EXECUTION_HOST_ID],
      tryHostIdForWorktree: () => LOCAL_EXECUTION_HOST_ID,
      ownerPlacementVisibilityFor: () => undefined,
      apply: (command) => {
        appliedCommand = command
        return Promise.resolve({ ok: true, result: {} })
      },
      answerLayoutWrite: async <T extends object>(request: () => Promise<T>) => ({
        ...(await request()),
        frameSeq: 1
      })
    })

    await queue([
      {
        worktreeId: WS,
        change: {
          open: {
            sessionId: 'chat-1',
            agent: 'codex',
            tabId: 'chat-tab-1',
            placement: { groupId: 'empty-1' }
          }
        }
      }
    ])

    expect(appliedCommand).toMatchObject({
      type: 'openAgentSessionTab',
      workspace: WS,
      tabId: 'chat-tab-1',
      groupId: 'empty-1'
    })
  })
})
