import { describe, expect, it, vi } from 'vitest'
import { makeTestBot } from '#shared/bots/core/bot.test-fixture'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'
import type { RpcContext } from '../core'
import type * as RpcChangeOriginModule from '../callers/rpc-change-origin'
import { updateBot } from './bots-update'

vi.mock('./bots/access/write-turn', () => ({
  readBotWriteTurn: async () => ({
    bot: { name: 'Scout' },
    turn: {
      typedByPerson: true,
      askedBy: [{ kind: 'person', source: 'orca', userId: 'sam' }]
    },
    inConversation: false
  })
}))
vi.mock('./bots/items/items-caller', () => ({ ownBotChat: () => ({}) }))
vi.mock('../callers/rpc-change-origin', async (importOriginal) => ({
  ...(await importOriginal<typeof RpcChangeOriginModule>()),
  botUpdateChangeOriginOf: () => ({
    by: { kind: 'bot', botId: 'bot-1', sessionId: 'session-1' }
  })
}))

const REFUSAL = 'Only your owner changes which Projects your bot is bound to'

function context(overrides: Partial<RpcContext>): RpcContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gates read only these fields.
  return {
    caller: LOCAL_CLI_RPC_CALLER,
    runtime: {
      bots: {
        list: () => [],
        enabled: () => true
      }
    },
    ...overrides
  } as unknown as RpcContext
}

const TERMINALS: Record<string, 'agent' | 'shell'> = {
  'term-agent': 'agent',
  'term-shell': 'shell'
}

function shellContext(caller: RpcContext['caller'], terminalHandle: string): RpcContext {
  return context({
    caller,
    orchestrationCompatibilityEvidence: { terminalHandle },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the gate reads only these runtime fields.
    runtime: {
      bots: { list: () => [], enabled: () => true },
      parts: {
        orchestration: {
          getOrchestrationDb: () => ({
            dispatchLookup: { getActiveDispatchForTerminal: () => undefined }
          })
        },
        records: {
          getTerminalHandleForPaneKey: () => null,
          teammateOfTerminalHandle: () => null
        },
        agents: {
          isTerminalRunningAgent: async (handle: string) => TERMINALS[handle] === 'agent'
        }
      }
    } as unknown as RpcContext['runtime']
  })
}

describe('bots.update Project binding authorization', () => {
  it('refuses a project binding change from a terminal an agent runs in', async () => {
    await expect(
      updateBot(
        { botId: 'bot-1', updates: { projectId: null } },
        shellContext(LOCAL_CLI_RPC_CALLER, 'term-agent')
      )
    ).rejects.toThrow(REFUSAL)
  })

  it('refuses a project binding change from a teammate', async () => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botShareScopeOf reads kind only.
    const callerScope = { kind: 'bot-share', accountId: 'sam' } as RpcContext['callerScope']
    await expect(
      updateBot(
        { botId: 'bot-1', updates: { projectIds: ['proj-a', 'proj-b'] } },
        context({ caller: DESKTOP_RPC_CALLER, callerScope })
      )
    ).rejects.toThrow(REFUSAL)
  })

  it('refuses a project binding change asked by a joined teammate in the bot chat', async () => {
    const bot = makeTestBot({
      id: 'bot-1',
      shares: [
        {
          kind: 'account',
          shareId: 'share-sam',
          accountId: 'sam',
          email: 'sam@example.com',
          addedAt: 1,
          acceptedAt: 2
        }
      ]
    })
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ownersRequestOnly reads only bots.list.
    const runtime = {
      bots: { list: () => [bot], enabled: () => true }
    } as unknown as RpcContext['runtime']
    await expect(
      updateBot(
        { botId: 'bot-1', botToken: 'token-1', updates: { projectId: null } },
        context({ caller: LOCAL_CLI_RPC_CALLER, runtime })
      )
    ).rejects.toThrow(REFUSAL)
  })
})
