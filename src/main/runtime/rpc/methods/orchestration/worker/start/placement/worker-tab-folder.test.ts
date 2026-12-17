import { describe, expect, it } from 'vitest'
import {
  build,
  testContext,
  WS
} from '../../../../../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import { applyLayoutCommand } from '../../../../../../../../shared/workspace-layout/workspace-layout-commands'
import { chatTabLayoutCommand } from '../../../../../../session-tabs/chat/agent-session-tab-layout'
import { workerTabFolder } from './worker-tab-folder'

const runtime = {
  ownedChatTab: (sessionId: string) =>
    sessionId === 'coordinator-chat' ? { tabId: 'chat-tab' } : null
}

describe('worker tab folder', () => {
  it('names --group, else the coordinator’s chat tab, else its pane’s tab', () => {
    expect(workerTabFolder(runtime, 'Run 7', 'term-tab:leaf', undefined)).toEqual({ name: 'Run 7' })
    const chatCaller = { sessionId: 'coordinator-chat' }
    expect(workerTabFolder(runtime, undefined, null, chatCaller)).toEqual({ withTabId: 'chat-tab' })
    expect(
      workerTabFolder(
        runtime,
        undefined,
        '11111111-1111-4111-8111-111111111111:00000000-0000-4000-8000-000000000001',
        undefined
      )
    ).toEqual({ withTabId: '11111111-1111-4111-8111-111111111111' })
    expect(workerTabFolder(runtime, undefined, null, undefined)).toBeUndefined()
  })

  it('opens a worker’s chat tab in its coordinator’s folder, in the same write', () => {
    const context = testContext()
    const { model } = build(context, [
      { type: 'createTerminalTab', workspace: WS },
      { type: 'createTerminalTab', workspace: WS }
    ])
    const [coordinator, other] = model.workspaces[WS]!.groups[0]!.tabOrder
    const grouped = build(
      context,
      [{ type: 'setTabFolder', workspace: WS, tabIds: [coordinator], folder: { name: 'Run 7' } }],
      model
    ).model
    const command = chatTabLayoutCommand(grouped.workspaces[WS], undefined, WS, {
      open: {
        sessionId: 'worker-chat',
        agent: 'claude',
        tabId: 'worker-tab',
        tabFolder: { withTabId: coordinator }
      }
    })
    const applied = applyLayoutCommand(grouped, command!, context)
    expect(applied.ok && applied.model.workspaces[WS]!.groups[0]!.folders).toEqual([
      expect.objectContaining({ name: 'Run 7', tabIds: [coordinator, 'worker-tab'] })
    ])
    expect(applied.ok && applied.model.workspaces[WS]!.groups[0]!.tabOrder).toEqual([
      coordinator,
      'worker-tab',
      other
    ])
  })
})
