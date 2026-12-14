import { expect, it } from 'vitest'
import { openCodexThread } from './codex-structured-thread-open'
import {
  chat,
  fakeCodex,
  launch
} from '../../app-server/shared-servers/codex-shared-server-pool-fixture'

// A profile may name a key Orca sets for its own tools or read-only threads; Orca's must win.
it("starts a thread with the profile's config under Orca's own thread config", async () => {
  const { servers, pool } = fakeCodex('ends', 'exited', true)
  const connection = await pool.open(launch(), chat().handlers, { sessionId: 'a', skillRoots: [] })
  await openCodexThread(
    connection,
    {
      cwd: '/work',
      resumeThreadId: null,
      profileConfig: { model: 'profile-model', 'mcp_servers.tools.url': 'http://profile' },
      threadConfig: { 'mcp_servers.tools.url': 'http://orca' }
    },
    null
  )
  const start = servers[0]!.requests.find(({ method }) => method === 'thread/start')
  expect(start?.params?.config).toMatchObject({
    model: 'profile-model',
    'mcp_servers.tools.url': 'http://orca'
  })
})
