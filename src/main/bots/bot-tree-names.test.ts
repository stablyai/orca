import { describe, expect, it } from 'vitest'
import type { AgentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { botTreeWorkerName, type BotTreeNameRuntime } from './bot-tree-names'

const PANE = 'tab-1:11111111-1111-4111-8111-111111111111'

const runtime = (customTitle: string | null): BotTreeNameRuntime => ({
  getWorkspaceSessionForWorktree: () => ({
    tabsByWorktree: { wt: [{ id: 'tab-1', customTitle }] }
  })
})

const store = (names: Record<string, string>) => ({
  getRecord: (sessionId: string) =>
    sessionId in names
      ? // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the name read touches only these fields.
        ({
          sessionId,
          conversationName: names[sessionId],
          location: { executionHostId: 'local', wslDistro: null }
        } as AgentSessionConversationView)
      : null
})

const chat = (sessionId: string) => ({ sessionId, paneKey: null, worktreeId: 'wt' })

describe('botTreeWorkerName', () => {
  it('reads each worker’s own current name by id, whatever its Task title', () => {
    const names = store({ a: 'Reviewer', b: 'Builder' })
    expect([chat('a'), chat('b')].map((w) => botTreeWorkerName(runtime(null), w, names))).toEqual([
      'Reviewer',
      'Builder'
    ])
    expect(botTreeWorkerName(runtime(null), chat('a'), store({ a: 'Renamed' }))).toBe('Renamed')
    expect(botTreeWorkerName(runtime(null), chat('gone'), names)).toBeNull()
    const terminal = { sessionId: null, paneKey: PANE, worktreeId: 'wt' }
    expect(botTreeWorkerName(runtime('Shell'), terminal, names)).toBe('Shell')
    expect(botTreeWorkerName(runtime(null), terminal, names)).toBeNull()
  })
})
