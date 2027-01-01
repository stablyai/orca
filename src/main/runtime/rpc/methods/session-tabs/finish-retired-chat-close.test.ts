import { expect, it, vi } from 'vitest'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { createQueuedMessageTestRig } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { finishRetiredChatClose } from './finish-retired-chat-close'

it('only confirms a retired chat once its provider exits and preserves a reopened tab', async () => {
  const rig = await createQueuedMessageTestRig()
  const id = 'session-alpha'
  const context = { runtime: new OrcaRuntimeService() }
  vi.spyOn(
    context.runtime.parts.chats,
    'currentLocalStructuredSessionPresentation'
  ).mockReturnValue(null)
  vi.spyOn(context.runtime.parts.chats, 'chatTabPeople').mockReturnValue(['owner'])
  vi.spyOn(context.runtime.parts.bots.records, 'list').mockReturnValue([])
  const retry = () =>
    finishRetiredChatClose(
      context,
      {
        worktree: 'workspace-1',
        publicationEpoch: 'published',
        snapshotVersion: 2,
        activeGroupId: null,
        activeTabId: null,
        activeTabType: null,
        tabs: []
      },
      'agent-session:session-alpha',
      id
    )
  setStructuredAgentSessionHost(rig.host)
  try {
    await eventually(() =>
      expect(rig.host.collaboratorsForTests().sessions.get(id)?.child?.phase).toBe('ready')
    )
    await rig.host.tabs.setSessionTabVisibility(id, true)
    await rig.store.backfillBackgroundSessions(() => false)
    await rig.host.tabs.setSessionTabVisibility(id, false)
    rig.closeSession.mockResolvedValueOnce(false)
    await expect(retry()).rejects.toThrow()
    expect(rig.store.getConversation(id)?.ownerObservation.claimStatus).not.toBe('released')
    await expect(retry()).resolves.toEqual({
      closed: true,
      retirementConfirmed: true,
      agentStopped: true
    })
    expect(rig.store.getConversation(id)?.ownerObservation.claimStatus).toBe('released')
    await expect(retry()).resolves.toMatchObject({ agentStopped: true })
    await rig.host.tabs.setSessionTabVisibility(id, true, 'agent-chat-tab-v1-new')
    await expect(retry()).resolves.toMatchObject({ refused: true })
    expect(rig.host.tabs.getSessionTabId(id)).toBe('agent-chat-tab-v1-new')
  } finally {
    setStructuredAgentSessionHost(null)
    await rig.dispose()
  }
})
