import { describe, expect, it } from 'vitest'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { RemoteLayoutSnapshotWorkspace } from '../../../shared/remote-runtime/session-graph/remote-layout-snapshot'
import { resolvePluginActiveAgent, type PluginActiveAgentSources } from './plugin-active-agent'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test double standing in for a large host type; it carries only the fields the code under test reads.
const fake = <T>(partial: unknown): T => partial as T

const WT = 'repo::/work/feature'
const CHAT = '11111111-1111-4111-8111-111111111111'

type TabSpec = { id: string; contentType: string; entityId: string; agent?: string }

function session(
  tabs: TabSpec[],
  activeTabId: string | null,
  extra: Partial<WorkspaceSessionState> = {}
): WorkspaceSessionState {
  return fake<WorkspaceSessionState>({
    activeTabIdByWorktree: {},
    activeGroupIdByWorktree: { [WT]: 'g1' },
    tabGroups: {
      [WT]: [{ id: 'g1', worktreeId: WT, activeTabId, tabOrder: tabs.map((tab) => tab.id) }]
    },
    unifiedTabs: {
      [WT]: tabs.map((tab) => ({
        id: tab.id,
        entityId: tab.entityId,
        contentType: tab.contentType,
        agentSessionAgent: tab.agent
      }))
    },
    terminalLayoutsByTabId: { term1: { activeLeafId: 'leaf-b' } },
    ...extra
  })
}

const TERMINALS = [
  { id: 'term_a', paneKey: 'term1:leaf-a' },
  { id: 'term_b', paneKey: 'term1:leaf-b' }
]

function sources(over: Partial<PluginActiveAgentSources> = {}): PluginActiveAgentSources {
  return {
    getWorkspaceSession: () =>
      session([{ id: 't', contentType: 'terminal', entityId: 'term1' }], 't'),
    agentStatuses: () => [],
    canonicalChatSessionId: (id) => id,
    readChat: () => null,
    ...over
  }
}

describe('resolvePluginActiveAgent', () => {
  it('names a chat by its /clear root and the provider session at the head of its chain', () => {
    const result = resolvePluginActiveAgent(
      sources({
        getWorkspaceSession: () =>
          session(
            [{ id: 'c', contentType: 'agent-session', entityId: CHAT, agent: 'claude' }],
            'c'
          ),
        canonicalChatSessionId: () => 'root-session',
        readChat: () => ({ providerSessionId: 'provider-9', agent: 'claude' })
      }),
      { worktreeId: WT, terminals: [] }
    )
    expect(result).toEqual({
      surface: 'chat',
      orcaSessionId: 'root-session',
      providerSessionId: 'provider-9',
      terminalId: null,
      agent: 'claude'
    })
  })

  it('joins the focused split pane to its terminal and its hook row', () => {
    const result = resolvePluginActiveAgent(
      sources({
        agentStatuses: () => [
          {
            paneKey: 'term1:leaf-a',
            worktreeId: WT,
            state: 'working',
            agentType: 'codex',
            stateStartedAt: 1
          },
          {
            paneKey: 'term1:leaf-b',
            worktreeId: WT,
            state: 'working',
            agentType: 'claude',
            stateStartedAt: 2,
            orcaSessionId: 'orca-1',
            providerSession: { id: 'prov-1' }
          }
        ]
      }),
      { worktreeId: WT, terminals: TERMINALS }
    )
    expect(result).toEqual({
      surface: 'terminal',
      orcaSessionId: 'orca-1',
      providerSessionId: 'prov-1',
      terminalId: 'term_b',
      agent: 'claude'
    })
  })

  it('keeps a plain shell a terminal with no agent identity', () => {
    expect(resolvePluginActiveAgent(sources(), { worktreeId: WT, terminals: TERMINALS })).toEqual({
      surface: 'terminal',
      orcaSessionId: null,
      providerSessionId: null,
      terminalId: 'term_b',
      agent: null
    })
  })

  it('answers null for an editor tab or an empty group, and undefined without a session', () => {
    const editor = sources({
      getWorkspaceSession: () =>
        session([{ id: 'e', contentType: 'editor', entityId: '/f.ts' }], 'e')
    })
    expect(resolvePluginActiveAgent(editor, { worktreeId: WT, terminals: [] })).toBeNull()
    const empty = sources({ getWorkspaceSession: () => session([], null) })
    expect(resolvePluginActiveAgent(empty, { worktreeId: WT, terminals: [] })).toBeNull()
    const none = sources({ getWorkspaceSession: () => null })
    expect(resolvePluginActiveAgent(none, { worktreeId: WT, terminals: [] })).toBeUndefined()
  })

  describe('a paired host workspace', () => {
    const HOST = 'runtime:env-1'
    const remoteSession = (tabs: TabSpec[], activeTabId: string) => session(tabs, activeTabId)
    const withHost = (
      remote: RemoteLayoutSnapshotWorkspace | undefined,
      tabs: TabSpec[],
      activeTabId: string
    ): PluginActiveAgentSources =>
      sources({
        getWorkspaceSession: (hostId) =>
          hostId === undefined
            ? fake<WorkspaceSessionState>({ activeWorkspaceExecutionHostId: HOST })
            : remoteSession(tabs, activeTabId),
        getRemoteLayoutSnapshotWorkspace: (environmentId, worktreeId) =>
          environmentId === 'env-1' && worktreeId === WT ? remote : undefined
      })

    const terminalTab: TabSpec = { id: 't', contentType: 'terminal', entityId: 'term1' }

    it('takes the pane facts from the layout the host last sent', () => {
      const remote = fake<RemoteLayoutSnapshotWorkspace>({
        tabs: [
          {
            type: 'terminal',
            id: 'x',
            parentTabId: 'term1',
            leafId: 'leaf-b',
            agentStatus: {
              agentType: 'codex',
              orcaSessionId: 'host-orca',
              providerSession: { id: 'host-prov' }
            }
          }
        ]
      })
      expect(
        resolvePluginActiveAgent(withHost(remote, [terminalTab], 't'), {
          worktreeId: WT,
          terminals: []
        })
      ).toEqual({
        surface: 'terminal',
        orcaSessionId: 'host-orca',
        providerSessionId: 'host-prov',
        terminalId: null,
        agent: 'codex'
      })
    })

    it('still answers when the host sent no layout yet', () => {
      expect(
        resolvePluginActiveAgent(withHost(undefined, [terminalTab], 't'), {
          worktreeId: WT,
          terminals: []
        })
      ).toEqual({
        surface: 'terminal',
        orcaSessionId: null,
        providerSessionId: null,
        terminalId: null,
        agent: null
      })
    })

    it('names a host chat from its tab, with no provider session the desktop does not hold', () => {
      const chatTab: TabSpec = { id: 'c', contentType: 'agent-session', entityId: CHAT }
      const remote = fake<RemoteLayoutSnapshotWorkspace>({
        tabs: [{ type: 'agent-session', id: 'c', sessionId: CHAT, agent: 'claude' }]
      })
      expect(
        resolvePluginActiveAgent(withHost(remote, [chatTab], 'c'), {
          worktreeId: WT,
          terminals: []
        })
      ).toEqual({
        surface: 'chat',
        orcaSessionId: CHAT,
        providerSessionId: null,
        terminalId: null,
        agent: 'claude'
      })
    })
  })
})
