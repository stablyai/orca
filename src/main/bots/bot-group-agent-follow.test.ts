import { expect, it, onTestFinished } from 'vitest'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  hostTestOperationId,
  HOST_TEST_LOCATION
} from '../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { makeTestBot } from './bot.test-fixture'
import { room, setup } from './bot-group-recovery.test-fixture'
import { syncBotLaunchOptions } from './bot-launch-sync'
import { createBotDefaultTargetResolver } from './bot-provider-switch-sync'

async function existingMember() {
  const group = room()
  const { sessionId, botId } = group.members[0]
  const initial = makeTestBot({
    id: botId,
    name: 'Scout',
    agent: 'claude',
    chatSessionId: 'owner-home',
    chatAgent: 'claude',
    launch: { model: 'claude-opus-4-6', options: { effort: 'medium' } }
  })
  let saved = initial
  const { groups, store } = setup({
    bots: { assertEnabled() {}, enabled: () => true, list: () => [saved] },
    ensureStructuredAgentSessionHost: async () => {},
    requireStore: () => ({ getSettings: () => ({}) }),
    updateFolderWorkspace: async () => {}
  })
  store.put(group)
  const wiring = {
    botOfRecord: () => saved,
    getSettings: () => ({}),
    groupMemberBotId: (id: string) => store.memberOf(id)?.member.botId
  }
  const rig = await createQueuedMessageTestRig({
    agent: 'claude',
    sessionId,
    restartable: true,
    location: {
      ...HOST_TEST_LOCATION,
      workspaceId: folderWorkspaceKey(saved.folderWorkspaceId),
      workspaceKind: 'folder'
    },
    attach: { options: { model: 'claude-opus-4-6', effort: 'medium' } },
    probeOwner: async () => ({ outcome: 'pid-absent' }),
    hostDeps: {
      resolveSwitchAccountHome: async () => ({ variable: 'CODEX_HOME', path: '/fixture/codex' }),
      resolveDefaultTargetSelection: createBotDefaultTargetResolver(wiring)
    }
  })
  setStructuredAgentSessionHost(rig.host)
  onTestFinished(async () => {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  })
  const post = async (text: string) => {
    const sent = await groups.send({
      groupId: group.id,
      messageId: hostTestOperationId(),
      text,
      revision: group.revision,
      followUps: 'queue'
    })
    const id = sent.turns[0].operationId
    await eventually(() =>
      expect(rig.dispatch.mock.calls.some(([call]) => call.clientMessageId === id)).toBe(true)
    )
    return id
  }
  const change = async (sync: boolean) => {
    saved = {
      ...initial,
      agent: 'codex',
      launch: { model: 'gpt-5.4', options: { effort: 'high' } }
    }
    if (sync) {
      await syncBotLaunchOptions(groups.runtime, botId, saved, initial, {
        via: 'settings',
        at: Date.now()
      })
    }
  }
  return { rig, sessionId, post, change, store, group }
}

it.each([true, false])(
  'dispatches the first independent room turn to the saved agent (sync at edit: %s)',
  async (sync) => {
    const { rig, sessionId, post, change } = await existingMember()
    const first = await post('Earlier message')
    await rig.settleAccepted(first, 'first')
    await change(sync)
    await post('After the edit')
    expect(rig.store.getRecord(sessionId)).toMatchObject({
      provider: 'codex',
      options: { model: 'gpt-5.4', effort: 'high' }
    })
    expect(await rig.journal().reads.operationSent(first)).toBe(true)
  }
)
