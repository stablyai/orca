import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { AgentSessionMcpServer } from '../../../../../shared/agent-session/options/protocol/agent-session-mcp'
import { summarizeContextUsage } from '../../../../../shared/native-chat/native-chat-context-usage-summary'
import type { Repo } from '../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../shared/worktree/types'
import { NativeChatSessionMenu } from './NativeChatSessionMenu'

const repo: Repo = {
  id: 'orca',
  path: '/Users/me/src/orca',
  displayName: 'orca',
  badgeColor: '',
  addedAt: 1,
  executionHostId: 'ssh:mac'
}

const worktree: Worktree = {
  id: 'orca::/Users/me/src/orca/workspaces/session-panels',
  repoId: repo.id,
  hostId: 'ssh:mac',
  path: '/Users/me/src/orca/workspaces/session-panels',
  displayName: 'session-panels',
  branch: 'session-panels',
  head: 'abc123',
  isBare: false,
  isMainWorktree: false,
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1
}

function server(
  name: string,
  status: AgentSessionMcpServer['status'],
  fields: Partial<AgentSessionMcpServer> = {}
): AgentSessionMcpServer {
  return {
    name,
    status,
    source: null,
    toolCount: null,
    error: null,
    canSignIn: false,
    canReconnect: false,
    canToggle: true,
    ...fields
  }
}

const SERVERS: AgentSessionMcpServer[] = [
  server('github', 'connected', { source: 'user', toolCount: 41 }),
  server('postgres', 'failed', { source: 'project', error: 'connection refused' }),
  server('claude.ai Linear', 'connected', { source: 'claudeai', toolCount: 70 }),
  server('claude.ai Gmail', 'needs-auth', { source: 'claudeai', canSignIn: true }),
  server('claude.ai Notion', 'disabled', { source: 'claudeai' })
]

const usage = summarizeContextUsage({
  usedTokens: 84_200,
  windowTokens: 200_000,
  percentage: 42,
  estimated: false,
  categories: [
    { name: 'System prompt', tokens: 3_100 },
    { name: 'System tools', tokens: 11_900 },
    { name: 'MCP tools', tokens: 9_400 },
    { name: 'Messages', tokens: 59_800 }
  ]
})

const mcpPanel = {
  isOpen: false,
  opens: 0,
  open: () => {},
  close: () => {},
  agent: 'claude',
  agentLabel: 'Claude Code'
}

function answerMcp(): void {
  const call = window.api.runtime.call
  Reflect.set(window.api, 'runtime', {
    ...window.api.runtime,
    call: async (args: Parameters<typeof call>[0]) =>
      args.method === 'agentSession.mcp'
        ? { ok: true, result: { status: 'ok', servers: SERVERS } }
        : call(args)
  })
}

const openMenu = (frame: HTMLElement): void => {
  frame.querySelector<HTMLButtonElement>('button[data-native-chat-session-menu]')?.click()
}

export const open = defineFixture({
  width: 420,
  store: {
    repos: [repo],
    worktreesByRepo: { [repo.id]: [worktree] },
    sshTargetLabels: new Map([['mac', 'mac']])
  },
  setup: answerMcp,
  render: () => (
    <div className="flex h-[620px] items-end justify-end bg-background p-4">
      <NativeChatSessionMenu
        source={{
          sessionId: 'session-1',
          target: { kind: 'local' },
          worktreeId: worktree.id,
          mcpPanel
        }}
        contextUsage={usage}
      />
    </div>
  ),
  interact: openMenu
})

export const nothingReported = defineFixture({
  width: 420,
  render: () => (
    <div className="flex h-80 items-end justify-end bg-background p-4">
      <NativeChatSessionMenu source={{ sessionId: 'session-2', target: { kind: 'local' } }} />
    </div>
  ),
  interact: openMenu
})
