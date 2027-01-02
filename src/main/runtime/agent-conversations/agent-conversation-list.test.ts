import { describe, expect, it, vi } from 'vitest'
import type { RuntimeWorktreePsResult } from '#shared/worktree/catalog/runtime-worktree-contracts'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { agentConversationPlaces, projectAgentConversationList } from './agent-conversation-list'

vi.mock('../../agent-hooks/server/agent-hook-server', () => ({
  agentHookServer: {
    terminalAgentPlaces: vi.fn(),
    getPublicStatusSnapshotForPane: vi.fn()
  }
}))
vi.mock('../workspaces/process-listing/runtime-worktree-agent-rows', () => ({
  runtimeWorktreeAgentRowNames: () => ({
    taskTitle: null,
    displayName: 'demo',
    conversationName: null
  })
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixtures fill only the fields the code under test reads
const partial = <T>(value: unknown): T => value as T

function psWith(agent: Record<string, unknown>): RuntimeWorktreePsResult {
  return partial<RuntimeWorktreePsResult>({
    worktrees: [
      { worktreeId: 'w1', displayName: 'main', repo: 'demo', workspaceKind: 'git', agents: [agent] }
    ],
    totalCount: 1,
    truncated: false
  })
}

const waiting = {
  paneKey: 'pane-1',
  orcaSessionId: 's1',
  state: 'waiting',
  agentType: 'claude',
  lastAssistantMessage: 'Ship it?',
  stateStartedAt: 1_000,
  updatedAt: 9_000
}

describe('agent list rows', () => {
  it('say when the state began, apart from the last update', () => {
    // A waiting agent that gets a later message keeps its original wait time.
    const [row] = projectAgentConversationList(psWith(waiting)).agents
    expect(row.stateStartedAt).toBe(1_000)
    expect(row.updatedAt).toBe(9_000)
  })

  it('leave the field out for a host that does not send it', () => {
    const { stateStartedAt: _dropped, ...older } = waiting
    const [row] = projectAgentConversationList(psWith(older)).agents
    expect(JSON.parse(JSON.stringify(row))).not.toHaveProperty('stateStartedAt')
  })
})

describe('agent show places', () => {
  it('say when the state began, apart from the last update', async () => {
    vi.mocked(agentHookServer.terminalAgentPlaces).mockResolvedValue(
      partial([{ paneKey: 'pane-1' }])
    )
    vi.mocked(agentHookServer.getPublicStatusSnapshotForPane).mockReturnValue(
      partial([
        {
          paneKey: 'pane-1',
          worktreeId: 'w1',
          orcaSessionId: 's1',
          state: 'waiting',
          agentType: 'claude',
          lastAssistantMessage: 'Ship it?',
          stateStartedAt: 1_000,
          receivedAt: 9_000
        }
      ])
    )
    const runtime = {
      parts: {
        records: {
          hasLiveTerminalForPaneKey: () => false,
          getTerminalHandleForPaneKey: () => null,
          getTerminalPtyIdForHandle: () => null
        },
        agents: { getAgentStatusOrchestrationContextForPaneKey: () => undefined },
        mail: { orchestrationSenderNames: { agentRowNamer: () => () => null } }
      }
    }
    const sessions = { getWorkspaceLabel: () => ({ workspace: 'main' }) }
    const [place] = await agentConversationPlaces(
      partial(runtime),
      partial(sessions),
      partial({ kind: 'terminal', orcaSessionId: 's1' })
    )
    expect(place.stateStartedAt).toBe(1_000)
    expect(place.updatedAt).toBe(9_000)
  })
})
