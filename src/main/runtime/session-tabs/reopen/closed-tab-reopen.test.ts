import { expect, it } from 'vitest'
import {
  emptyModel,
  testContext,
  WS
} from '../../../../shared/workspace-layout/commands/workspace-layout-command.test-fixture'
import '../../../../shared/workspace-layout/persistence/workspace-layout-save'
import { applyLayoutCommand } from '../../../../shared/workspace-layout/workspace-layout-commands'
import type {
  LayoutCommand,
  LayoutContext
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import { ClosedTabReopenStack } from './closed-tab-reopen-stack'
import {
  recordingLayoutClose,
  reopenClosedTab,
  type ClosedTabReopenHost
} from './closed-tab-reopen'

function setup(context: LayoutContext) {
  let model = emptyModel()
  const apply = async (command: LayoutCommand) => {
    const reply = applyLayoutCommand(model, command, context)
    if (!reply.ok) {
      throw new Error(`${command.type} refused: ${reply.code}`)
    }
    model = reply.model
    return reply
  }
  const layoutWorkspace = () => model.workspaces[WS]
  const host: ClosedTabReopenHost = {
    stack: new ClosedTabReopenStack(),
    resolveWorktreeId: async (selector) => selector,
    layoutWorkspace,
    tabIdOf: (_workspace, kind, entityId) =>
      layoutWorkspace()?.tabs.find((tab) => tab.kind === kind && tab.entityId === entityId)?.id ??
      null,
    browserPageOf: () => undefined,
    applyLayoutCommand: (command) => {
      if (command.type === 'renameTabs') {
        throw new Error('Expected a workspace layout command')
      }
      return apply(command)
    },
    createTerminal: async (workspace, { groupId }) => {
      await apply({ type: 'createTerminalTab', workspace, groupId, tabId: 'A2' })
      return 'A2'
    },
    createBrowser: async () => null,
    publishRows: () => {},
    showToCaller: async () => {}
  }
  return {
    apply,
    layoutWorkspace,
    closeA: () => {
      const command: Parameters<typeof recordingLayoutClose>[1] = {
        type: 'closeTabs',
        workspace: WS,
        tabIds: ['A'],
        recordClose: 'user'
      }
      return recordingLayoutClose(host, command, () => apply(command))
    },
    reopen: () => reopenClosedTab(host, WS)
  }
}

it('reopens server tabs in their pin partition and keeps the lead chat first', async () => {
  const bot = setup({ ...testContext(), leadChatOf: () => 'home-session' })
  await bot.apply({
    type: 'openAgentSessionTab',
    workspace: WS,
    tabId: 'home',
    sessionId: 'home-session',
    agent: 'claude'
  })
  for (const tabId of ['A', 'B']) {
    await bot.apply({ type: 'createTerminalTab', workspace: WS, tabId })
  }
  for (const tabId of ['B', 'A']) {
    await bot.apply({ type: 'setTabProps', workspace: WS, tabId, isPinned: true })
  }
  await bot.closeA()
  await bot.reopen()
  const botLayout = bot.layoutWorkspace()
  expect(botLayout?.groups[0]?.tabOrder).toEqual(['home', 'B', 'A2'])
  expect(botLayout?.tabs.find((tab) => tab.id === 'A2')?.isPinned).toBe(true)

  const server = setup(testContext())
  for (const tabId of ['A', 'B', 'C']) {
    await server.apply({ type: 'createTerminalTab', workspace: WS, tabId })
  }
  await server.closeA()
  await server.apply({ type: 'setTabProps', workspace: WS, tabId: 'B', isPinned: true })
  await server.reopen()
  const layout = server.layoutWorkspace()
  expect(layout?.groups[0]?.tabOrder).toEqual(['B', 'A2', 'C'])
  expect(layout?.tabs.filter((tab) => tab.isPinned).map((tab) => tab.id)).toEqual(['B'])
})
