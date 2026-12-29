import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import type { WorkspaceSessionState } from '#shared/workspace-session/workspace-session-state-types'
import type { RemoteLayoutSnapshotWorkspace } from '#shared/remote-runtime/session-graph/remote-layout-snapshot'
import type { PublishedWorkspaceLayout } from '#shared/workspace-layout/published-layout/workspace-layout-published'
import { toSshExecutionHostId } from '#shared/execution-host/execution-host'
import { toWebTerminalSurfaceTabId } from '#shared/workspace-layout/terminal-surface-id'
import { RemoteServerTabFrames } from '../../runtime/workspace-layout/remote-server-tab-frames'
import {
  REMOTE_SERVER_TAB_SELECTION_FILE_NAME,
  RemoteServerTabSelectionStore
} from '../../runtime/workspace-layout/remote-server-tab-selection-store'
import {
  resolvePluginActiveAgent as resolveWithTarget,
  type PluginActiveAgentSources
} from './plugin-active-agent'

const resolvePluginActiveAgent = (
  sources: PluginActiveAgentSources,
  input: Parameters<typeof resolveWithTarget>[1]
) => resolveWithTarget(sources, input).activeAgent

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

  it('names the agent a chat switched to, not the one its saved tab opened with', () => {
    const result = resolvePluginActiveAgent(
      sources({
        getWorkspaceSession: () =>
          session(
            [{ id: 'c', contentType: 'agent-session', entityId: CHAT, agent: 'claude' }],
            'c'
          ),
        readChat: () => ({ providerSessionId: null, agent: 'codex' })
      }),
      { worktreeId: WT, terminals: [] }
    )
    expect(result?.agent).toBe('codex')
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
    // The desktop mirrors a paired host's terminal tab under an encoded id; the host's own layout keeps the raw one.
    const MIRROR = toWebTerminalSurfaceTabId('term1')
    const mirrorLayouts = { terminalLayoutsByTabId: { [MIRROR]: { activeLeafId: 'leaf-b' } } }
    const withHost = (
      remote: RemoteLayoutSnapshotWorkspace | undefined,
      tabs: TabSpec[],
      activeTabId: string
    ): PluginActiveAgentSources =>
      sources({
        getWorkspaceSession: (hostId) =>
          hostId === HOST ? session(tabs, activeTabId, fake(mirrorLayouts)) : undefined,
        getRemoteLayoutSnapshotWorkspace: (environmentId, worktreeId) =>
          environmentId === 'env-1' && worktreeId === WT ? remote : undefined
      })
    const input = { worktreeId: WT, hostId: HOST, terminals: [] } as const

    const terminalTab: TabSpec = { id: 't', contentType: 'terminal', entityId: MIRROR }

    it('takes the pane facts from the layout the host last sent, through the mirrored tab id', () => {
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
      const resolved = resolveWithTarget(withHost(remote, [terminalTab], 't'), input)
      expect(resolved.activeAgent).toEqual({
        surface: 'terminal',
        orcaSessionId: 'host-orca',
        providerSessionId: 'host-prov',
        terminalId: null,
        agent: 'codex'
      })
      expect(resolved.target).toEqual({ tabId: MIRROR, leafId: 'leaf-b', environmentId: 'env-1' })
    })

    it('names no agent of a split tab whose focused pane is unknown', () => {
      const pane = (leafId: string, agentType: string) => ({
        type: 'terminal',
        id: `term1::${leafId}`,
        parentTabId: 'term1',
        leafId,
        agentStatus: { agentType, orcaSessionId: agentType, providerSession: { id: agentType } }
      })
      const split = fake<RemoteLayoutSnapshotWorkspace>({
        tabs: [pane('leaf-a', 'codex'), pane('leaf-b', 'claude')]
      })
      const unfocused = {
        ...withHost(split, [terminalTab], 't'),
        getWorkspaceSession: () => session([terminalTab], 't', { terminalLayoutsByTabId: {} })
      }
      expect(resolvePluginActiveAgent(unfocused, input)).toEqual({
        surface: 'terminal',
        orcaSessionId: null,
        providerSessionId: null,
        terminalId: null,
        agent: null
      })
    })

    it('keeps watching the host while an editor is focused', () => {
      const editor = [{ id: 'e', contentType: 'editor', entityId: '/work/a.ts' }]
      expect(resolveWithTarget(withHost(undefined, editor, 'e'), input)).toEqual({
        activeAgent: null,
        target: { environmentId: 'env-1' }
      })
    })

    it('reports a saved tab selection that loads after the first read', async () => {
      const directory = await mkdtemp(join(tmpdir(), 'orca-tab-selection-'))
      const selection = { groups: { g1: { activeTabId: 'c2', recentTabIds: [] } } }
      await writeFile(
        join(directory, REMOTE_SERVER_TAB_SELECTION_FILE_NAME),
        JSON.stringify({ version: 1, servers: { 'env-1': { [WT]: selection } } })
      )
      const store = new RemoteServerTabSelectionStore()
      const loaded: unknown[] = []
      store.onTabSelectionChanged((environmentId) =>
        loaded.push([environmentId, store.get(environmentId)?.[WT]])
      )
      store.initialize(directory)
      await store.ready()
      expect(loaded).toEqual([['env-1', selection]])
      store.dispose()
      await rm(directory, { recursive: true, force: true })
    })

    it('still answers when the host sent no layout yet', () => {
      expect(resolvePluginActiveAgent(withHost(undefined, [terminalTab], 't'), input)).toEqual({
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
      expect(resolvePluginActiveAgent(withHost(remote, [chatTab], 'c'), input)).toEqual({
        surface: 'chat',
        orcaSessionId: CHAT,
        providerSessionId: null,
        terminalId: null,
        agent: 'claude'
      })
    })

    it('never borrows the tabs of a local workspace with the same id', () => {
      const local = sources({
        getWorkspaceSession: (hostId) =>
          hostId === undefined
            ? session([{ id: 't', contentType: 'terminal', entityId: 'term1' }], 't')
            : undefined,
        readLiveFocusedTab: () => ({ kind: 'terminal', tabId: 'term1', leafId: 'leaf-b' })
      })
      expect(resolvePluginActiveAgent(local, input)).toBeUndefined()
    })
  })

  describe('where the focused tab is read from', () => {
    it('prefers the live rows over a session that still shows the previous tab', () => {
      const stale = sources({
        readLiveFocusedTab: () => ({ kind: 'chat', sessionId: CHAT, agent: 'claude' })
      })
      expect(
        resolvePluginActiveAgent(stale, { worktreeId: WT, terminals: TERMINALS })
      ).toMatchObject({ surface: 'chat', agent: 'claude' })
      const unpublished = sources({ readLiveFocusedTab: () => undefined })
      expect(
        resolvePluginActiveAgent(unpublished, { worktreeId: WT, terminals: TERMINALS })
      ).toMatchObject({ surface: 'terminal', terminalId: 'term_b' })
    })

    it('reads an SSH workspace from its own session partition', () => {
      const SSH = toSshExecutionHostId('target-1')
      const ssh = sources({
        getWorkspaceSession: (hostId) =>
          hostId === SSH
            ? session(
                [{ id: 'c', contentType: 'agent-session', entityId: CHAT, agent: 'codex' }],
                'c'
              )
            : undefined
      })
      expect(
        resolvePluginActiveAgent(ssh, { worktreeId: WT, hostId: SSH, terminals: [] })
      ).toMatchObject({ surface: 'chat', agent: 'codex' })
    })

    it('reads layout.remoteClient.v1 paired focus from live layout and tab selection without frozen legacy fallback', () => {
      const CHAT_2 = '22222222-2222-4222-8222-222222222222'
      const HOST = 'runtime:env-1' as const
      const layout: PublishedWorkspaceLayout = {
        worktreeId: WT,
        groups: [{ id: 'g1', tabIds: ['c1', 'c2', 't1'] }],
        tabs: [
          {
            id: 'c1',
            kind: 'agent-session',
            entityId: CHAT,
            executionHostId: 'local',
            createdAt: 1,
            customTitle: null,
            color: null,
            agentSessionAgent: 'claude'
          },
          {
            id: 'c2',
            kind: 'agent-session',
            entityId: CHAT_2,
            executionHostId: 'local',
            createdAt: 2,
            customTitle: null,
            color: null,
            agentSessionAgent: 'antigravity'
          },
          {
            id: 't1',
            kind: 'terminal',
            entityId: 'term-remote',
            executionHostId: 'local',
            createdAt: 3,
            customTitle: 'Setup',
            color: null,
            terminal: {
              root: { type: 'leaf', leafId: 'l1' },
              panes: [{ leafId: 'l1' }]
            }
          }
        ],
        editorFiles: [],
        browserTabs: []
      }
      const selectionStore = new RemoteServerTabSelectionStore()
      const notified: string[][] = []
      selectionStore.onTabSelectionChanged((_envId, worktrees) => notified.push([...worktrees]))
      selectionStore.apply('env-1', {
        [WT]: { activeGroupId: 'g1', groups: { g1: { activeTabId: 'c2', recentTabIds: ['c2'] } } }
      })
      expect(notified).toEqual([[WT]])

      // Frozen legacy session points at c1; pure-client live state must win and never fall back.
      const pureSources = sources({
        getWorkspaceSession: () =>
          session(
            [{ id: 'c1', contentType: 'agent-session', entityId: CHAT, agent: 'claude' }],
            'c1'
          ),
        readPureClientRemoteFocus: () => ({
          isPureClient: true,
          layout,
          tabSelection: selectionStore.get('env-1')?.[WT]
        })
      })
      expect(
        resolvePluginActiveAgent(pureSources, { worktreeId: WT, hostId: HOST, terminals: [] })
      ).toEqual({
        surface: 'chat',
        orcaSessionId: CHAT_2,
        providerSessionId: null,
        terminalId: null,
        agent: 'antigravity'
      })

      // The layout names no agent; the server's last tab frame does, never a twin's row on this machine.
      const frames = new RemoteServerTabFrames()
      frames.record('env-1', 'session.tabs.subscribeAll', {
        id: '1',
        ok: true,
        result: {
          type: 'snapshots',
          snapshots: [
            {
              worktree: WT,
              tabs: [
                {
                  type: 'terminal',
                  id: 'term-remote::l1',
                  parentTabId: 'term-remote',
                  leafId: 'l1',
                  agentStatus: { agentType: 'codex', providerSession: { id: 'prov-7' } }
                }
              ]
            }
          ]
        },
        _meta: { runtimeId: 'r' }
      })
      expect(
        resolvePluginActiveAgent(
          sources({
            readPureClientRemoteFocus: () => ({
              isPureClient: true,
              layout: { ...layout, groups: [{ id: 'g1', tabIds: ['t1'] }], tabs: [layout.tabs[2]] },
              tabFrame: frames.get('env-1', WT)
            }),
            agentStatuses: () => [
              {
                paneKey: 'term-remote:l1',
                worktreeId: WT,
                state: 'working',
                agentType: 'claude',
                stateStartedAt: 1,
                providerSession: { id: 'prov-local' }
              }
            ]
          }),
          { worktreeId: WT, hostId: HOST, terminals: [] }
        )
      ).toMatchObject({ surface: 'terminal', providerSessionId: 'prov-7', agent: 'codex' })

      // Missing workspace on a pure-client server must not fall back to the frozen legacy session.
      const deletedSources = sources({
        getWorkspaceSession: () =>
          session(
            [{ id: 'c1', contentType: 'agent-session', entityId: CHAT, agent: 'claude' }],
            'c1'
          ),
        readPureClientRemoteFocus: () => ({ isPureClient: true, layout: undefined })
      })
      expect(
        resolvePluginActiveAgent(deletedSources, { worktreeId: WT, hostId: HOST, terminals: [] })
      ).toBeUndefined()
      selectionStore.dispose()
    })
  })
})
