import { describe, expect, it } from 'vitest'
import { agentListProjects, buildAgentList, DEFAULT_AGENT_LIST_VIEW } from './agent-list-model'
import type { AgentListInput } from './agent-list-rows'

function makeInput(): AgentListInput {
  return {
    hosts: [{ id: 'mac-1' }],
    hostStates: { 'mac-1': 'connected' },
    now: 10_000,
    worktreeInfo: {
      'mac-1': {
        hostId: 'mac-1',
        totalWorktrees: 1,
        activeCount: 1,
        agents: [
          {
            worktreeId: 'orca::/orca',
            workspaceName: 'master',
            repo: 'orca',
            branch: 'refs/heads/master',
            agent: {
              paneKey: 'open-1',
              agentType: 'claude',
              state: 'working',
              stateStartedAt: 5_000,
              lastMessageAt: 9_000,
              prompt: 'Release build',
              lastAssistantMessage: 'Working',
              thread: { id: 't-open', state: 'open', at: 9_000 }
            } as NonNullable<AgentListInput['worktreeInfo'][string]['agents']>[number]['agent']
          }
        ]
      }
    },
    closedThreads: {
      'mac-1': [
        {
          thread: {
            id: 't-closed',
            state: 'closed',
            at: 8_000,
            worktreeId: 'doop::/doop',
            agentType: 'claude'
          } as unknown as NonNullable<
            NonNullable<AgentListInput['closedThreads']>[string]
          >[number]['thread'],
          entry: {
            worktreeId: 'doop::/doop',
            workspaceName: 'main',
            repo: 'doop',
            branch: 'refs/heads/main',
            agent: {
              paneKey: 'closed-1',
              agentType: 'claude',
              state: 'idle',
              stateStartedAt: 7_000,
              lastMessageAt: 8_000,
              prompt: 'Closed chat',
              lastAssistantMessage: 'Done'
            } as NonNullable<AgentListInput['worktreeInfo'][string]['agents']>[number]['agent']
          }
        },
        {
          thread: {
            id: 't-done',
            state: 'done',
            at: 6_000,
            doneAt: 7_500,
            worktreeId: 'done-proj::/done',
            agentType: 'claude'
          } as unknown as NonNullable<
            NonNullable<AgentListInput['closedThreads']>[string]
          >[number]['thread'],
          entry: {
            worktreeId: 'done-proj::/done',
            workspaceName: 'main',
            repo: 'done-proj',
            branch: 'refs/heads/main',
            agent: {
              paneKey: 'done-1',
              agentType: 'claude',
              state: 'idle',
              stateStartedAt: 6_000,
              lastMessageAt: 6_000,
              prompt: 'Explicitly done chat',
              lastAssistantMessage: 'Done'
            } as NonNullable<AgentListInput['worktreeInfo'][string]['agents']>[number]['agent']
          }
        }
      ]
    }
  }
}

describe('agent-list showClosed filter', () => {
  it('hides closed-tab threads and closed-only projects by default while keeping open and done threads', () => {
    const input = makeInput()
    const hidden = buildAgentList(input, {
      view: { ...DEFAULT_AGENT_LIST_VIEW, groupBy: 'project' },
      hostFilter: null,
      query: ''
    })
    expect(hidden.sections.map((s) => `${s.kind}:${s.title ?? ''}`)).toEqual([
      'project:orca',
      'thread-done:'
    ])
    expect(agentListProjects(input, null, false).map((p) => p.name)).toEqual(['done-proj', 'orca'])
  })

  it('surfaces closed-tab threads when showClosed is enabled', () => {
    const input = makeInput()
    const shown = buildAgentList(input, {
      view: { ...DEFAULT_AGENT_LIST_VIEW, groupBy: 'project', showClosed: true },
      hostFilter: null,
      query: ''
    })
    expect(shown.sections.map((s) => `${s.kind}:${s.title ?? ''}`)).toEqual([
      'project:orca',
      'project:doop',
      'thread-done:'
    ])
    expect(agentListProjects(input, null, true).map((p) => p.name)).toEqual([
      'done-proj',
      'doop',
      'orca'
    ])
  })
})
