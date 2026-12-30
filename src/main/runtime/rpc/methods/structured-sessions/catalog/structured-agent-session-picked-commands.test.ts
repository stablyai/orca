import { describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { readPickedAgentCommands } from './structured-agent-session-picked-commands'

const SESSION = 'session-1'
const COMMANDS = [{ name: 'review', description: 'Review the diff' }]

function createHost(isBotHome: boolean) {
  const record = {
    sessionId: SESSION,
    provider: 'claude',
    permissionMode: 'full-access',
    location: { kind: 'local', workspaceId: 'workspace-1' },
    launchDirectory: '/tmp/work',
    lease: { claimKeyId: 'key-1' },
    updatedAt: 1
  }
  const host = {
    deps: {
      store: { getRecord: () => record },
      agents: {
        definition: () => ({}),
        registration: () => ({ adapter: { atRestCommands: { read: () => COMMANDS } } })
      },
      adapter: {},
      isProviderSwitchReleased: () => false,
      isBotHome: () => isBotHome
    }
  }
  return host as unknown as StructuredAgentSessionHost
}

describe('readPickedAgentCommands before switching is released', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a pick's catalog reads only the account home.
  const runtime = { resolveStructuredAgentAccountHome: vi.fn(async () => undefined) } as never

  it("lists a bot chat's picked agent commands, since its sends may switch", async () => {
    const reply = await readPickedAgentCommands(createHost(true), runtime, SESSION, {
      agent: 'codex'
    })
    expect(reply.commands).toEqual(COMMANDS)
  })

  it('lists nothing for an ordinary chat, whose sends refuse the pick', async () => {
    const reply = await readPickedAgentCommands(createHost(false), runtime, SESSION, {
      agent: 'codex'
    })
    expect(reply).toEqual({})
  })
})
