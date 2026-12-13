import { expect, it, vi } from 'vitest'
import { prepareAcpLaunch } from './acp-structured-launch-preparation'

// agy's per-chat slot copies its login the way this launch's own account preparation left it, so
// the slot and the chat's home sign in as the same saved account.
it("hands the launch's prepared account to its session store", async () => {
  const prepareSessionStore = vi.fn(async () => ({ args: [] }))
  const launch = {
    command: 'agy',
    env: {},
    sessionId: 'chat-1',
    dataDirectory: '/data',
    spec: {
      command: 'agy',
      account: { prepare: vi.fn(async () => ({ key: 'acct-b', target: 'acct-b' })) },
      prepareSessionStore
    }
  }
  await prepareAcpLaunch(
    async () => launch,
    () => {}
  )
  expect(prepareSessionStore).toHaveBeenCalledWith(
    expect.objectContaining({ preparedAccount: { key: 'acct-b', target: 'acct-b' } })
  )
})
