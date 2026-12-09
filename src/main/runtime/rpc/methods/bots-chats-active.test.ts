import { expect, it } from 'vitest'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import {
  authorityProfile,
  openAuthorityRuntime
} from '../../agent-session/lifecycle/structured-agent-session-tab-authority.test-support'
import { RpcDispatcher } from '../dispatcher'
import { BOT_CHATS_METHODS } from './bots-chats'
import { selectMobileSessionTab } from '../../session-tabs/layout/mobile-session-tab-selection'
import { LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'

const HOME = '00000000-0000-4000-8000-000000000001'
const CLEARED = '00000000-0000-4000-8000-000000000002'
const SIDE = '00000000-0000-4000-8000-000000000003'

it('reports the host workspace selection by stable chat ID, not the asking chat or another device', async () => {
  const fixture = await authorityProfile([CLEARED, SIDE], {
    records: [HOME, CLEARED, SIDE],
    visible: [CLEARED, SIDE],
    recordFields: {
      [HOME]: {
        conversationCommand: {
          command: 'clear',
          state: 'completed',
          replacementSessionId: CLEARED,
          operationId: 'clear-home',
          callerKey: 'caller',
          phase: 'committed'
        }
      }
    }
  })
  const bot = makeTestBot({ folderWorkspaceId: fixture.folderId, chatSessionId: CLEARED })
  fixture.profile.saveBot(bot)
  const { runtime, workspace } = await openAuthorityRuntime(fixture)
  const dispatcher = new RpcDispatcher({ runtime, methods: BOT_CHATS_METHODS })
  const read = async (paired = false) => {
    const reply = await dispatcher.dispatch(
      {
        id: 'chats',
        authToken: '',
        method: 'bots.chats',
        params: { botId: bot.id, all: true, callerSessionId: SIDE }
      },
      paired
        ? {
            pairedDeviceId: 'phone',
            clientKind: 'mobile',
            callerScope: { kind: 'runtime-paired', grants: [] }
          }
        : { caller: LOCAL_CLI_RPC_CALLER }
    )
    expect(reply).toMatchObject({ ok: true })
    return reply
  }

  const noSelection = await read()
  expect(noSelection).toMatchObject({
    result: {
      chats: expect.arrayContaining([
        expect.objectContaining({ id: HOME }),
        expect.objectContaining({ id: SIDE })
      ])
    }
  })
  expect(JSON.stringify(noSelection)).not.toContain('"active"')

  runtime.attachWindow(1)
  function publish(selected: string | null, version: number) {
    const tabs: RuntimeMobileSessionTabsSnapshot['tabs'] = [CLEARED, SIDE].map((sessionId) => ({
      type: 'agent-session',
      id: `agent-session:${sessionId}`,
      sessionId,
      agent: 'codex',
      title: sessionId,
      isActive: selected === sessionId
    }))
    if (selected === null) {
      tabs.push({
        type: 'file',
        id: 'readme',
        title: 'README.md',
        filePath: '/README.md',
        relativePath: 'README.md',
        language: 'markdown',
        isDirty: false,
        isActive: true
      })
    }
    const snapshot: RuntimeMobileSessionTabsSnapshot = {
      worktree: workspace,
      publicationEpoch: 'graph-1',
      snapshotVersion: version,
      activeGroupId: null,
      activeTabId: selected === null ? 'readme' : `agent-session:${selected}`,
      activeTabType: selected === null ? 'file' : 'agent-session',
      tabs
    }
    runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'renderer-1',
      mobileSessionTabs: [snapshot]
    })
  }

  publish(CLEARED, 1)
  expect(await read()).toMatchObject({
    result: {
      chats: expect.arrayContaining([
        expect.objectContaining({ id: HOME, active: true }),
        expect.objectContaining({ id: SIDE, active: false })
      ])
    }
  })
  publish(SIDE, 2)
  expect(await read()).toMatchObject({
    result: {
      chats: expect.arrayContaining([
        expect.objectContaining({ id: HOME, active: false }),
        expect.objectContaining({ id: SIDE, active: true })
      ])
    }
  })
  expect(JSON.stringify(await read(true))).not.toContain('"active"')

  const current = runtime.mobileSessionTabsByWorktree.get(workspace)!
  const homeTab = current.tabs.find(
    (tab) => tab.type === 'agent-session' && tab.sessionId === CLEARED
  )!
  runtime.storeMobileSessionSnapshot(workspace, selectMobileSessionTab(current, homeTab))
  expect(JSON.stringify(await read())).not.toContain('"active"')

  publish(null, 3)
  expect(await read()).toMatchObject({
    result: {
      chats: expect.arrayContaining([
        expect.objectContaining({ id: HOME, active: false }),
        expect.objectContaining({ id: SIDE, active: false })
      ])
    }
  })
})
