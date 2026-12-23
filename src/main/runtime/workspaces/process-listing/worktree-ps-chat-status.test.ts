import { expect, it } from 'vitest'
import {
  HOST_TEST_LOCATION,
  HOST_TEST_NOW,
  HOST_TEST_SESSION as sessionId
} from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { worktreePsChatStatus } from './worktree-ps-chat-status'

it('keeps a closed chat’s confirmed Sleep mark scoped to its workspace after its status row disappears', async () => {
  const rig = await createQueuedMessageTestRig()
  try {
    const { host } = rig
    const { workspaceId } = HOST_TEST_LOCATION
    const read = worktreePsChatStatus(host)
    await host.setSessionTabVisibility(sessionId, true)
    await host.setSessionTabVisibility(sessionId, false)
    expect(read?.(sessionId, workspaceId)?.sleptAt).toBeUndefined()

    await host.sleepWorkspace(workspaceId, true)

    expect(read?.(sessionId, workspaceId)?.sleptAt).toBe(HOST_TEST_NOW)
    expect(read?.(sessionId, 'another-workspace')?.sleptAt).toBeUndefined()
  } finally {
    await rig.dispose()
  }
})
