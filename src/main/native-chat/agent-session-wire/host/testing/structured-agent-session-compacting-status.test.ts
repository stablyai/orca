import { afterEach, expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../../shared/agent-session/agent-session-wire'
import {
  applyAgentSessionStatusEvent,
  revokeAgentSessionStatusLive
} from '../../../../../shared/agent-session/view/agent-session-status-snapshot-fold'
import { NATIVE_CHAT_COMPACTING_ACTIVITY } from '../../../../../shared/native-chat/transcript/turns/native-chat-turn-status'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

// Every other screen (an item, the sidebar, a phone) reads the shared status, never the open chat's activity.
it('says a chat is compacting in the shared status, only while its live agent is', async () => {
  rig = await createQueuedMessageTestRig()
  const snapshot = new Map<string, AgentSessionStatusSummary>()
  let events = 0
  rig.host.subscribeStatus({
    id: 'item',
    emit: (event) => {
      events += 1
      applyAgentSessionStatusEvent(snapshot, event)
    }
  })
  await rig.workingSend()
  const activity = (text: string) => rig!.providerEvents().setActivity!({ turnId: 'turn-1', text })
  const compacting = () => snapshot.get(SESSION)?.compacting

  activity(NATIVE_CHAT_COMPACTING_ACTIVITY)
  await eventually(() => expect(compacting()).toBe(true))
  // Lost contact keeps the row and drops what only a live agent can say.
  expect(revokeAgentSessionStatusLive(snapshot).get(SESSION)?.compacting).toBeUndefined()

  // Ordinary activity turns it off once; more of it sends no status.
  activity('Reading files')
  await eventually(() => expect(compacting()).toBeUndefined())
  const sent = events
  activity('Reading more files')
  activity('Running tests')
  activity(NATIVE_CHAT_COMPACTING_ACTIVITY)
  await eventually(() => expect(compacting()).toBe(true))
  expect(events).toBe(sent + 1)

  await rig.host.close(SESSION, 'evict')
  await eventually(() => expect(compacting()).toBeUndefined())
})
