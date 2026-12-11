import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { ClaudeAtRestCommandCatalog } from '../../../../../claude/command-catalog/claude-at-rest-commands'
import { createQueuedMessageTestRig } from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { discoverSkills } from '../../../../../skills/discovery/skill-native-discovery'
import { call } from '../protocol/structured-agent-session-rpc.test-fixture'
import {
  SESSION,
  STRUCTURED_CLIENT
} from '../protocol/structured-agent-session-rpc-client.test-fixture'

it('reads the draft target’s account and pinned folder while the original agent still owns the chat', async () => {
  const rig = await createQueuedMessageTestRig()
  const cwd = join(rig.root, 'subfolder')
  const account = join(rig.root, 'claude')
  const catalog = new ClaudeAtRestCommandCatalog({
    resolveWorkspacePath: async () => rig.root,
    discover: (args) => discoverSkills({ ...args, homeDir: join(rig.root, 'home') })
  })
  try {
    for (const [dir, name] of [
      [join(cwd, '.claude', 'commands'), 'from-folder.md'],
      [join(account, 'commands'), 'from-account.md']
    ] as const) {
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, name), 'Fixture command')
    }
    const before = await rig.store.pinLaunchDirectory(SESSION, cwd)
    const target = rig.host.deps.agents.registration('claude')!
    target.adapter.atRestCommands = catalog
    setStructuredAgentSessionHost(rig.host)
    const reply = await call(
      'agentSession.commands',
      { sessionId: SESSION, pickedAgent: { agent: 'claude' } },
      STRUCTURED_CLIENT,
      {
        resolveStructuredAgentAccountHome: async () => ({
          variable: 'CLAUDE_CONFIG_DIR',
          path: account
        })
      }
    )
    expect(reply).toMatchObject({
      ok: true,
      result: {
        commands: expect.arrayContaining([
          expect.objectContaining({ name: 'from-folder' }),
          expect.objectContaining({ name: 'from-account' })
        ])
      }
    })
    expect(rig.store.getRecord(SESSION)).toEqual(before)
  } finally {
    setStructuredAgentSessionHost(null)
    catalog.dispose()
    await rig.dispose()
  }
})
