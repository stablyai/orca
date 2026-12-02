import { expect, it, vi } from 'vitest'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { savedStructuredAgentSessionStatus } from '../../native-chat/agent-session-wire/observations/structured-agent-session-saved-status'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { makeStructuredAgentStatusSubject } from '../../../shared/agent-status/contracts/agent-status-subject'
import { makeTestBot } from '../../../shared/bots/bot.test-fixture'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { createOrchestrationRpcHarness } from '../rpc/methods/orchestration/rpc-test-harness'
import { botChatTakingMailNow } from '../rpc/methods/bots-chats'
import { closeFinishedAgentChats } from './agent-chat-close'

it('retires an old non-Worker bot tab while its conversation still accepts mail', async () => {
  const sessionId = testOrcaSessionId('6970f8ab-6dc4-4715-99d1-39300c993f0f')
  const bot = makeTestBot()
  const location = {
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
    workspaceKind: 'folder'
  } as const
  const subject = makeStructuredAgentStatusSubject(location, sessionId)
  const h = createOrchestrationRpcHarness()
  const { runtime, ctx } = h.setup(false)
  const rig = await createQueuedMessageTestRig({ sessionId, location })
  try {
    setStructuredAgentSessionHost(rig.host)
    vi.spyOn(runtime.bots, 'list').mockReturnValue([bot])
    vi.spyOn(runtime.lookAround, 'botOfLook').mockReturnValue(null)
    vi.spyOn(runtime.lookAround, 'botOfTidyUp').mockReturnValue(null)
    vi.spyOn(runtime, 'captureStructuredAgentSessionPresentation').mockReturnValue({
      raw: null,
      saved: []
    })
    vi.spyOn(runtime, 'currentLocalStructuredSessionPresentation').mockReturnValue(null)
    vi.spyOn(runtime, 'readChatCloseProtection').mockReturnValue(null)
    await rig.host.close(sessionId, 'evict')
    await rig.host.setSessionTabVisibility(sessionId, true)
    await rig.store.updateRecord(sessionId, {
      kind: 'last-turn',
      lastTurn: { state: 'settled', at: 1_700_000_000_000, reply: 'Saved reply' }
    })
    agentHookServer.ingestStructuredStatus(
      savedStructuredAgentSessionStatus(rig.store.getConversation(sessionId)!),
      subject
    )

    const options = { olderThanMs: 60 * 60_000 }
    expect(await closeFinishedAgentChats(ctx, { ...options, probe: true })).toEqual({
      candidates: 1,
      closed: 0,
      skipped: 0,
      skippedByReason: {}
    })
    expect(rig.host.isSessionTabVisible(sessionId)).toBe(true)
    expect(await closeFinishedAgentChats(ctx, options)).toMatchObject({ candidates: 1, closed: 1 })
    expect(rig.host.isSessionTabVisible(sessionId)).toBe(false)
    expect(rig.store.getConversation(sessionId)?.lastTurn?.reply).toBe('Saved reply')
    expect(botChatTakingMailNow(runtime, bot, sessionId)?.sessionId).toBe(sessionId)
  } finally {
    agentHookServer.dropStructuredStatus(subject)
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
    h.cleanup()
    await rig.dispose()
  }
})
