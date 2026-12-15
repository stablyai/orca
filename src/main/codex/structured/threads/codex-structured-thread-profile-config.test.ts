import { parse as parseToml } from 'smol-toml'
import { expect, it } from 'vitest'
import { openCodexThread } from './codex-structured-thread-open'
import {
  chat,
  fakeCodex,
  launch
} from '../../app-server/shared-servers/codex-shared-server-pool-fixture'

// Codex applies override keys in no fixed order and a table replaces what it lands on, so a
// profile table beside Orca's dotted key could drop Orca's value. Each path must have one key.
it("starts a thread with the profile as leaf keys under Orca's own thread config", async () => {
  const { servers, pool } = fakeCodex('ends', 'exited', true)
  const connection = await pool.open(launch(), chat().handlers, {
    sessionId: 'a',
    skillRoots: []
  })
  // The nested shape the profile reader returns for a profile file.
  const profileConfig = parseToml(`
model = "profile-model"
[mcp_servers.tools]
url = "http://profile"
startup_timeout_sec = 5
[mcp_servers.docs]
command = "docs"
args = ["--stdio"]
[mcp_servers.docs.env]
TOKEN = "profile"
[mcp_servers.empty]
[projects."/home/u/.config"]
trust_level = "trusted"
`)
  await openCodexThread(
    connection,
    {
      cwd: '/work',
      resumeThreadId: null,
      profileConfig,
      threadConfig: {
        'mcp_servers.tools.url': 'http://orca',
        'mcp_servers.docs.env': { TOKEN: 'orca' }
      }
    },
    null
  )
  const start = servers[0]!.requests.find(({ method }) => method === 'thread/start')
  // The pool's own session env keys are not the profile's; they are left out of the comparison.
  const sent = Object.entries(start?.params?.config ?? {}).filter(
    ([key]) => !key.startsWith('shell_environment_policy.set.')
  )
  expect(Object.fromEntries(sent)).toEqual({
    model: 'profile-model',
    'mcp_servers.tools.url': 'http://orca',
    'mcp_servers.tools.startup_timeout_sec': 5,
    'mcp_servers.docs.command': 'docs',
    'mcp_servers.docs.args': ['--stdio'],
    'mcp_servers.docs.env': { TOKEN: 'orca' },
    'mcp_servers.empty': {},
    projects: { '/home/u/.config': { trust_level: 'trusted' } }
  })
})
