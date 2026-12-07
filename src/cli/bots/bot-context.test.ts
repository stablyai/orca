import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { BOT_CONTEXT_HANDLERS } from './bot-context'

function makeClient(
  handler: (method: string, params?: Record<string, unknown>) => Promise<unknown>,
  isRemote = false
): RuntimeClient {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bot context handler uses only client.call and client.isRemote.
  return {
    isRemote,
    call: async (method: string, params?: Record<string, unknown>) => handler(method, params)
  } as unknown as RuntimeClient
}

describe('CLI bot context contract', () => {
  afterEach(() => vi.restoreAllMocks())

  it('aggregates repos, active worktrees, non-released workers, and open bot items with CLI status names', async () => {
    const client = makeClient(async (method) => {
      if (method === 'repo.list') {
        return {
          id: '1',
          ok: true,
          result: {
            repos: [
              {
                id: 'repo_1',
                displayName: 'app',
                path: '/repos/app',
                badgeColor: '#fff',
                addedAt: 1
              }
            ]
          },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      if (method === 'worktree.ps') {
        return {
          id: '2',
          ok: true,
          result: {
            worktrees: [
              {
                worktreeId: 'repo_1::/wt/active',
                repoId: 'repo_1',
                repo: 'app',
                path: '/wt/active',
                branch: 'feat/demo',
                isArchived: false,
                isMainWorktree: false,
                hasHostSidebarActivity: true,
                parentWorktreeId: null,
                childWorktreeIds: [],
                displayName: 'demo',
                workspaceStatus: 'in-progress',
                sortOrder: 0,
                linkedIssue: null,
                linkedPR: { number: 12, state: 'OPEN', url: 'https://github.com/org/app/pull/12' },
                linkedLinearIssue: null,
                linkedGitLabMR: null,
                linkedGitLabIssue: null,
                comment: '',
                isPinned: false,
                isActive: true,
                unread: false,
                liveTerminalCount: 1,
                hasAttachedPty: true,
                lastOutputAt: null,
                preview: '',
                status: 'working',
                agents: [
                  {
                    paneKey: 'p1',
                    address: 'term_1',
                    parentPaneKey: null,
                    state: 'working',
                    agentType: 'codex',
                    prompt: 'fix bug',
                    taskTitle: 'Fix bug',
                    displayName: null,
                    lastAssistantMessage: null,
                    toolName: null,
                    toolInput: null,
                    interrupted: false,
                    stateStartedAt: 1,
                    updatedAt: 2
                  }
                ]
              },
              {
                worktreeId: 'bot::home',
                repoId: 'bot',
                repo: 'bot',
                path: '/bots/coord',
                branch: '',
                isArchived: false,
                isMainWorktree: false,
                hasHostSidebarActivity: false,
                parentWorktreeId: null,
                childWorktreeIds: [],
                displayName: 'coord',
                workspaceStatus: 'todo',
                sortOrder: 1,
                linkedIssue: null,
                linkedPR: null,
                linkedLinearIssue: null,
                linkedGitLabMR: null,
                linkedGitLabIssue: null,
                comment: '',
                isPinned: false,
                isActive: false,
                unread: false,
                liveTerminalCount: 0,
                hasAttachedPty: false,
                lastOutputAt: null,
                preview: '',
                status: 'idle',
                agents: [],
                botHome: true
              }
            ],
            totalCount: 2,
            truncated: false
          },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      if (method === 'bots.items.list') {
        return {
          id: '3',
          ok: true,
          result: {
            botId: 'bot_1',
            botName: 'coord',
            items: [
              {
                uid: 'u1',
                number: 7,
                version: 1,
                owner: { botId: 'bot_1', name: 'coord' },
                chat: { id: 'c1', kind: 'home', title: null },
                title: 'Ship compound CLI',
                description: '',
                doneMeans: 'Merged',
                status: 'working',
                closeNote: null,
                question: null,
                wait: null,
                links: [],
                createdAt: 1,
                updatedAt: 2,
                lastActivityAt: 2,
                snoozedUntil: null
              }
            ],
            counts: { working: 1 }
          },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      if (method === 'orchestration.workerList') {
        return {
          id: '4',
          ok: true,
          result: {
            workers: [
              {
                dispatchId: 'ctx_live',
                taskId: 'task_live',
                runId: 'run_1',
                workerState: 'working',
                dispatchStatus: 'running',
                agentTerminalHandle: 'term_1',
                terminalState: 'active'
              },
              {
                dispatchId: 'ctx_old',
                taskId: 'task_old',
                runId: 'run_1',
                workerState: 'completed',
                dispatchStatus: 'completed',
                agentTerminalHandle: null,
                terminalState: 'released'
              }
            ],
            counts: { active: 1, released: 1 },
            page: { hasMore: false, nextCursor: null, total: 2 }
          },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      throw new RuntimeClientError('method_not_found', `Unexpected ${method}`)
    })

    const logged: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      logged.push(line)
    })

    await BOT_CONTEXT_HANDLERS['bot context']({
      flags: new Map(),
      client,
      cwd: '/tmp',
      json: true
    })

    const envelope: {
      ok: boolean
      result: {
        bot: { id: string; name: string }
        repos: { id: string }[]
        worktrees: { items: { worktreeId: string }[] }
        workers: { items: { dispatchId: string }[]; counts: Record<string, number> }
        items: { items: { number: number; status: string }[]; counts: Record<string, number> }
      }
    } = JSON.parse(logged.at(-1) ?? '{}')
    expect(envelope.ok).toBe(true)
    expect(envelope.result.bot).toEqual({ id: 'bot_1', name: 'coord' })
    expect(envelope.result.repos.map((r) => r.id)).toEqual(['repo_1'])
    // Bot home folders are excluded from worktrees.
    expect(envelope.result.worktrees.items.map((w) => w.worktreeId)).toEqual(['repo_1::/wt/active'])
    // Released workers are filtered out by default while counts still reflect them.
    expect(envelope.result.workers.items.map((w) => w.dispatchId)).toEqual(['ctx_live'])
    expect(envelope.result.workers.counts).toEqual({ active: 1, released: 1 })
    // Stored `working` status is translated to CLI `in_progress` in JSON output.
    expect(envelope.result.items.items).toMatchObject([{ number: 7, status: 'in_progress' }])
    expect(envelope.result.items.counts).toEqual({ in_progress: 1 })
  })

  it('degrades gracefully with a warning if orchestration.workerList fails', async () => {
    const client = makeClient(async (method) => {
      if (method === 'repo.list') {
        return { id: '1', ok: true, result: { repos: [] }, _meta: { runtimeId: 'rt_1' } }
      }
      if (method === 'worktree.ps') {
        return {
          id: '2',
          ok: true,
          result: { worktrees: [], totalCount: 0, truncated: false },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      if (method === 'bots.items.list') {
        return {
          id: '3',
          ok: true,
          result: { botId: 'bot_1', botName: 'coord', items: [], counts: {} },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      throw new RuntimeClientError('method_not_found', 'workerList unavailable')
    }, true)

    const logged: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      logged.push(line)
    })

    await BOT_CONTEXT_HANDLERS['bot context']({
      flags: new Map(),
      client,
      cwd: '/tmp',
      json: true
    })

    const envelope: {
      ok: boolean
      result: { workers: { items: unknown[] }; warnings?: string[] }
    } = JSON.parse(logged.at(-1) ?? '{}')
    expect(envelope.ok).toBe(true)
    expect(envelope.result.workers.items).toEqual([])
    expect(envelope.result.warnings).toEqual(['Could not read workers: workerList unavailable'])
  })
})
