import type { WebSocket } from 'ws'
import {
  RUNTIME_PROTOCOL_VERSION,
  MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION
} from '../../src/shared/remote-runtime/protocol/protocol-version'
import {
  applyTerminalQuickCommandMutation,
  type TerminalQuickCommandMutation
} from '../../src/shared/terminal/quick-commands/terminal-quick-commands'
import type { TerminalQuickCommand } from '../../src/shared/terminal/quick-commands/terminal-quick-command-types'
import { handleMockFilePreviewRequest } from './mock-server-file-preview-data'
import { handleMockBotItemsRequest } from './mock-server-bot-items-scenario'
import {
  handleMockForkedChatsRequest,
  resetMockForkedChatsState
} from './mock-server-forked-chats-scenario'
import { handleMockGitRequest, resetMockGitState } from './mock-server-git-state'
import { handleMockGroupRoomRequest } from './mock-server-group-room-scenario'
import { handleMockHostMetadataRequest } from './mock-server-host-metadata-rpc'
import { handleMockAccountRequest, resetMockAccountSubscriptions } from './mock-server-account-rpc'
import { resetMockAccountState } from './mock-server-account-state'
import {
  handleMockNativeChatRequest,
  resetMockNativeChatState,
  type MockNativeChatOptions
} from './mock-server-native-chat-scenario'
import { handleMockSessionTabsRequest } from './mock-server-session-tabs-fixture'
import { handleMockTasksRequest } from './mock-server-tasks-rpc'
import { handleMockTerminalRequest } from './mock-server-terminal-stream'
import { createMockRepos, createMockWorktrees, readScenarioNumber } from './mobile-lag-scenario'

export type MockRequestOptions = {
  nativeChat?: MockNativeChatOptions
  forkedChats?: boolean
  botItems?: boolean
  groupRoom?: boolean
}

const MOCK_REPO_COUNT = readScenarioNumber('MOCK_REPO_COUNT', 2)
const MOCK_WORKTREE_COUNT = readScenarioNumber('MOCK_WORKTREE_COUNT', 2)
const MOCK_RPC_DELAY_MS = readScenarioNumber('MOCK_RPC_DELAY_MS', 0)

const FAKE_REPOS = createMockRepos(MOCK_REPO_COUNT)
let fakeWorktrees = createMockWorktrees(FAKE_REPOS, MOCK_WORKTREE_COUNT)

const INITIAL_QUICK_COMMANDS: readonly TerminalQuickCommand[] = [
  {
    id: 'qc-codex-review',
    label: 'codex review',
    action: 'agent-prompt',
    agent: 'codex',
    prompt: 'please review this diff for correctness and edge cases.',
    scope: { type: 'global' }
  },
  {
    id: 'qc-dev-server',
    label: 'dev server',
    action: 'terminal-command',
    command: 'pnpm dev',
    appendEnter: true,
    scope: { type: 'global' }
  }
]

// Mutable commands let mock-backed mobile sheet add/edit/delete like a paired desktop.
let fakeQuickCommands: TerminalQuickCommand[] = INITIAL_QUICK_COMMANDS.map((cmd) => ({ ...cmd }))

export function resetMockHostState(): void {
  fakeWorktrees = createMockWorktrees(FAKE_REPOS, MOCK_WORKTREE_COUNT)
  fakeQuickCommands = INITIAL_QUICK_COMMANDS.map((cmd) => ({ ...cmd }))
  mockScenarioSummary.worktreeCount = fakeWorktrees.length
  resetMockGitState()
  resetMockAccountSubscriptions()
  resetMockAccountState()
  resetMockNativeChatState()
  resetMockForkedChatsState()
}

export type RpcRequest = {
  id: string
  method: string
  deviceToken?: string
  params?: Record<string, unknown>
}

export type RpcResponse = {
  id: string
  ok: boolean
  result?: unknown
  error?: { code: string; message: string }
  streaming?: true
  _meta: { runtimeId: string }
}

export type RpcRespond = (response: RpcResponse, shouldSend?: () => boolean) => void

export const mockScenarioSummary = {
  repoCount: FAKE_REPOS.length,
  worktreeCount: fakeWorktrees.length,
  rpcDelayMs: MOCK_RPC_DELAY_MS
}

export function success(id: string, result: unknown, streaming?: boolean): RpcResponse {
  const resp: RpcResponse = { id, ok: true, result, _meta: { runtimeId: 'mock-runtime' } }
  if (streaming) {
    resp.streaming = true
  }
  return resp
}

export function error(id: string, code: string, message: string): RpcResponse {
  return { id, ok: false, error: { code, message }, _meta: { runtimeId: 'mock-runtime' } }
}

function responseDelayFor(method: string): number {
  const methodOverride =
    process.env[`MOCK_RPC_DELAY_${method.replace(/\W/g, '_').toUpperCase()}_MS`]
  if (!methodOverride) {
    return MOCK_RPC_DELAY_MS
  }
  const parsed = Number(methodOverride)
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : MOCK_RPC_DELAY_MS
}

function repoSelectorToId(repoSelector: unknown): string | null {
  if (typeof repoSelector !== 'string') {
    return null
  }
  return repoSelector.startsWith('id:') ? repoSelector.slice(3) : repoSelector
}

function terminalListWorktreeId(worktreeSelector: unknown): string | undefined {
  if (typeof worktreeSelector === 'string' && worktreeSelector.length > 0) {
    return worktreeSelector.startsWith('id:') ? worktreeSelector.slice(3) : worktreeSelector
  }
  return fakeWorktrees.find((worktree) => worktree.isActive)?.worktreeId
}

export function handleRequest(
  request: RpcRequest,
  send: (response: RpcResponse) => void,
  ws: WebSocket,
  options?: MockRequestOptions
): void {
  const respond: RpcRespond = (response, shouldSend) => {
    const deliver = () => {
      if (shouldSend?.() !== false) {
        send(response)
      }
    }
    const delay = responseDelayFor(request.method)
    if (delay > 0) {
      setTimeout(deliver, delay)
      return
    }
    deliver()
  }

  // Each returns false for methods it does not own; first owner wins.
  if (
    handleMockGroupRoomRequest(request, respond, success, options?.groupRoom) ||
    handleMockBotItemsRequest(request, respond, success, options?.botItems) ||
    handleMockForkedChatsRequest(request, respond, success, options?.forkedChats) ||
    handleMockGitRequest(request, respond, success) ||
    handleMockFilePreviewRequest(request, respond, success, error) ||
    handleMockAccountRequest(request, respond, success, error) ||
    handleMockTasksRequest(request, respond, success) ||
    handleMockHostMetadataRequest(request, respond, success) ||
    handleMockNativeChatRequest(request, respond, success, error, ws, options?.nativeChat) ||
    handleMockSessionTabsRequest(request, respond, success, terminalListWorktreeId) ||
    handleMockTerminalRequest(request, respond, success, ws, terminalListWorktreeId)
  ) {
    return
  }

  switch (request.method) {
    case 'status.get':
      respond(
        success(request.id, {
          runtimeId: 'mock-runtime',
          protocolVersion: RUNTIME_PROTOCOL_VERSION,
          minCompatibleMobileVersion: MIN_COMPATIBLE_RUNTIME_CLIENT_VERSION,
          capabilities: ['accounts.codex-reset-credit.v1', 'mobile.tasks.v1'],
          graphStatus: 'ready',
          windowCount: 1,
          tabCount: 2,
          terminalCount: 2
        })
      )
      break

    case 'worktree.ps':
      respond(
        success(request.id, {
          worktrees: fakeWorktrees,
          totalCount: fakeWorktrees.length,
          truncated: false
        })
      )
      break

    case 'repo.list':
      respond(success(request.id, { repos: FAKE_REPOS }))
      break

    case 'settings.get':
      respond(
        success(request.id, {
          settings: {
            defaultTuiAgent: 'codex',
            disabledTuiAgents: [],
            agentCmdOverrides: {}
          }
        })
      )
      break

    case 'settings.getTerminalQuickCommands':
      respond(success(request.id, { terminalQuickCommands: fakeQuickCommands }))
      break

    case 'settings.updateTerminalQuickCommands': {
      const updates = (request.params ?? {}) as { mutation?: TerminalQuickCommandMutation }
      if (updates.mutation) {
        fakeQuickCommands = applyTerminalQuickCommandMutation(fakeQuickCommands, updates.mutation)
      }
      respond(success(request.id, { terminalQuickCommands: fakeQuickCommands }))
      break
    }

    case 'ui.get':
      respond(
        success(request.id, {
          ui: {
            groupBy: 'repo',
            sortBy: 'recent',
            hideSleepingWorkspaces: false,
            hideDefaultBranchWorkspace: false,
            filterRepoIds: [],
            collapsedGroups: [],
            trustedOrcaHooks: {}
          }
        })
      )
      break

    case 'ui.set':
      respond(success(request.id, { ok: true }))
      break

    case 'ui.getChatPickerUses':
      respond(success(request.id, { limit: 0, uses: [] }))
      break

    case 'repo.hooks':
      respond(
        success(request.id, {
          hooks: null,
          source: null,
          setupRunPolicy: 'run-by-default',
          setupTrust: null
        })
      )
      break

    case 'preflight.detectAgents':
    case 'preflight.detectRemoteAgents':
      respond(success(request.id, ['claude', 'codex', 'gemini', 'antigravity']))
      break

    case 'worktree.create': {
      const repoId = repoSelectorToId(request.params?.repo) ?? FAKE_REPOS[0]?.id ?? 'repo-1'
      const repo = FAKE_REPOS.find((candidate) => candidate.id === repoId) ?? FAKE_REPOS[0]
      const name = String(request.params?.name ?? `mock-${fakeWorktrees.length + 1}`)
      const created = createMockWorktrees(repo ? [repo] : FAKE_REPOS, 1)[0]
      const next =
        created && repo
          ? {
              ...created,
              worktreeId: `${repo.id}::${repo.path}/worktrees/${name}`,
              repoId: repo.id,
              repo: repo.displayName,
              path: `${repo.path}/worktrees/${name}`,
              branch: `feature/${name}`,
              displayName: name,
              isActive: true
            }
          : null
      if (next) {
        fakeWorktrees = [next, ...fakeWorktrees.map((w) => ({ ...w, isActive: false }))]
        mockScenarioSummary.worktreeCount = fakeWorktrees.length
      }
      respond(
        success(request.id, {
          worktree: {
            id: next?.worktreeId ?? `repo-1::/tmp/orca-mobile-repro/${name}`,
            worktreeId: next?.worktreeId
          }
        })
      )
      break
    }

    case 'worktree.show': {
      const worktreeId = terminalListWorktreeId(request.params?.worktree)
      const matched =
        fakeWorktrees.find((worktree) => worktree.worktreeId === worktreeId) ?? fakeWorktrees[0]
      respond(success(request.id, { worktree: matched ?? null }))
      break
    }

    case 'worktree.activate': {
      const selector = String(request.params?.worktree ?? '')
      const id = selector.startsWith('id:') ? selector.slice(3) : selector
      fakeWorktrees = fakeWorktrees.map((w) => ({ ...w, isActive: w.worktreeId === id }))
      respond(success(request.id, { ok: true }))
      break
    }

    case 'worktree.rm': {
      // No default: a delete that names no workspace must fail here, not take the active one.
      const selector = request.params?.worktree
      if (!fakeWorktrees.some((worktree) => `id:${worktree.worktreeId}` === selector)) {
        respond(error(request.id, 'selector_not_found', 'No such workspace'))
        break
      }
      fakeWorktrees = fakeWorktrees.filter((worktree) => `id:${worktree.worktreeId}` !== selector)
      respond(success(request.id, { removed: true }))
      break
    }

    case 'worktree.set':
      // Read state, pins and names the phone writes; the mock takes them without keeping them.
      respond(success(request.id, { ok: true }))
      break

    case 'files.open':
    case 'files.openDiff':
      respond(
        success(request.id, {
          worktree: request.params?.worktree ?? 'id:mock',
          relativePath: request.params?.relativePath ?? '',
          kind: 'text',
          opened: true
        })
      )
      break

    default:
      respond(error(request.id, 'method_not_found', `Unknown method: ${request.method}`))
  }
}
