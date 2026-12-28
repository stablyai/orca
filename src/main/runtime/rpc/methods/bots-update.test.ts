import { describe, expect, it } from 'vitest'
import { DESKTOP_RPC_CALLER, LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'
import type { RpcContext } from '../core'
import { updateBot } from './bots-update'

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
      getOrchestrationDb: () => ({
        dispatchLookup: { getActiveDispatchForTerminal: () => undefined }
      }),
      parts: {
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
})
