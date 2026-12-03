// @vitest-environment happy-dom
// #30861: a chat closed while its create was in flight kept a conversation reader once the create answered.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cleanupCreateMessageFixture,
  created,
  deferred,
  layoutOwner,
  mocks,
  resetCreateMessageFixture,
  start,
  target
} from './structured-agent-session-launch-create-message.test-fixture'
import { cancelStructuredAgentLaunch } from './structured-agent-session-launch'
import { findStructuredAgentSessionReadOwner } from '../../../components/native-chat/session/structured/read/structured-agent-session-read-owner-registry'

describe.each([true, false])('layout owner is main: %s', (isMain) => {
  let restore: (() => void) | undefined
  beforeEach(() => {
    restore = resetCreateMessageFixture()
    layoutOwner.isMain = isMain
  })
  afterEach(() => cleanupCreateMessageFixture(restore))

  it('leaves no conversation reader when the create answers after the close', async () => {
    const create = deferred<unknown>()
    mocks.call.mockReturnValue(create.promise)
    const launch = start()
    await vi.waitFor(() => expect(mocks.call).toHaveBeenCalledOnce())

    expect(cancelStructuredAgentLaunch('workspace-1', launch.sessionId)).toBe(true)
    create.resolve(created())

    await expect(launch.launchResult).rejects.toThrow('structured session launch cancelled')
    expect(findStructuredAgentSessionReadOwner(launch.sessionId, target)).toBeUndefined()
    // Main owns the layout: it hears the close so it can close the chat its create made.
    expect(mocks.call.mock.calls.map(([, method]) => method)).toEqual(
      isMain ? ['agentSession.create', 'agentSession.close'] : ['agentSession.create']
    )
  })
})
