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
                unverifiableTerminalCount: 2,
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
        worktrees: {
          items: { worktreeId: string; unverifiableTerminalCount?: number }[]
          totalCount: number
          truncated: boolean
        }
        workers: { items: { dispatchId: string }[]; counts: Record<string, number> }
        items: { items: { number: number; status: string }[]; counts: Record<string, number> }
      }
    } = JSON.parse(logged.at(-1) ?? '{}')
    expect(envelope.ok).toBe(true)
    expect(envelope.result.bot).toEqual({ id: 'bot_1', name: 'coord' })
    expect(envelope.result.repos.map((r) => r.id)).toEqual(['repo_1'])
    // Bot home folders are excluded from worktrees and unverifiableTerminalCount is preserved.
    expect(envelope.result.worktrees.items).toMatchObject([
      { worktreeId: 'repo_1::/wt/active', unverifiableTerminalCount: 2 }
    ])
    expect(envelope.result.worktrees.totalCount).toBe(1)
    expect(envelope.result.worktrees.truncated).toBe(false)
    // Released workers are filtered out by default while counts still reflect them.
    expect(envelope.result.workers.items.map((w) => w.dispatchId)).toEqual(['ctx_live'])
    expect(envelope.result.workers.counts).toEqual({ active: 1, released: 1 })
    // Stored `working` status is translated to CLI `in_progress` in JSON output.
    expect(envelope.result.items.items).toMatchObject([{ number: 7, status: 'in_progress' }])
    expect(envelope.result.items.counts).toEqual({ in_progress: 1 })
  })

  it('degrades gracefully with a warning and preserves resolved Run scope if orchestration.workerList fails', async () => {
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
      flags: new Map<string, string | boolean>([['run', 'run_bound']]),
      client,
      cwd: '/tmp',
      json: true
    })

    const envelope: {
      ok: boolean
      result: {
        workers: { items: unknown[]; scope: { run?: string; source: string } }
        warnings?: string[]
      }
    } = JSON.parse(logged.at(-1) ?? '{}')
    expect(envelope.ok).toBe(true)
    expect(envelope.result.workers.items).toEqual([])
    expect(envelope.result.workers.scope).toEqual({ run: 'run_bound', source: 'flag' })
    expect(envelope.result.warnings).toEqual(['Could not read workers: workerList unavailable'])
  })

  it('validates --limit <= 100, caps repos and filtered worktrees, forwards cursors, and prints host/cursor hints in text', async () => {
    const calls: { method: string; params?: Record<string, unknown> }[] = []
    const client = makeClient(async (method, params) => {
      calls.push({ method, params })
      if (method === 'repo.list') {
        return {
          id: '1',
          ok: true,
          result: {
            repos: [
              {
                id: 'repo_1',
                displayName: 'app-a',
                path: '/repos/a',
                badgeColor: '#fff',
                addedAt: 1
              },
              {
                id: 'repo_2',
                displayName: 'app-b',
                path: '/repos/b',
                badgeColor: '#fff',
                addedAt: 2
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
                sortOrder: 0,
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
              },
              {
                worktreeId: 'repo_1::/wt/one',
                repoId: 'repo_1',
                repo: 'app-a',
                hostId: 'runtime:srv_1',
                path: '/wt/one',
                branch: 'feat/one',
                isArchived: false,
                isMainWorktree: false,
                hasHostSidebarActivity: true,
                parentWorktreeId: null,
                childWorktreeIds: [],
                displayName: 'one',
                workspaceStatus: 'in-progress',
                sortOrder: 1,
                linkedIssue: null,
                linkedPR: null,
                linkedLinearIssue: null,
                linkedGitLabMR: null,
                linkedGitLabIssue: null,
                comment: '',
                isPinned: false,
                isActive: true,
                unread: false,
                liveTerminalCount: 0,
                hasAttachedPty: false,
                lastOutputAt: null,
                preview: '',
                status: 'idle',
                agents: []
              },
              {
                worktreeId: 'repo_1::/wt/two',
                repoId: 'repo_1',
                repo: 'app-a',
                hostId: 'local',
                path: '/wt/two',
                branch: 'feat/two',
                isArchived: false,
                isMainWorktree: false,
                hasHostSidebarActivity: true,
                parentWorktreeId: null,
                childWorktreeIds: [],
                displayName: 'two',
                workspaceStatus: 'in-progress',
                sortOrder: 2,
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
                agents: []
              }
            ],
            totalCount: 3,
            truncated: false,
            hostScope: {
              hostIds: ['local', 'runtime:srv_1'],
              omittedHostIds: []
            }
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
            items: [],
            counts: {},
            nextCursor: 'item_cur_2'
          },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      if (method === 'orchestration.workerList') {
        return {
          id: '4',
          ok: true,
          result: {
            workers: [],
            counts: {},
            page: { hasMore: true, nextCursor: 'worker_cur_2', total: 5 }
          },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      throw new RuntimeClientError('method_not_found', `Unexpected ${method}`)
    }, true)

    // Limit > 100 is rejected before issuing any RPC.
    await expect(
      BOT_CONTEXT_HANDLERS['bot context']({
        flags: new Map<string, string | boolean>([['limit', '101']]),
        client,
        cwd: '/tmp',
        json: true
      })
    ).rejects.toThrow('--limit must be between 1 and 100')
    expect(calls).toEqual([])

    const logged: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      logged.push(line)
    })

    await BOT_CONTEXT_HANDLERS['bot context']({
      flags: new Map<string, string | boolean>([
        ['limit', '1'],
        ['items-cursor', 'item_cur_1'],
        ['workers-cursor', 'worker_cur_1'],
        ['run', 'run_1']
      ]),
      client,
      cwd: '/tmp',
      json: false
    })

    expect(calls.find((call) => call.method === 'bots.items.list')?.params).toMatchObject({
      cursor: 'item_cur_1',
      limit: 1
    })
    expect(calls.find((call) => call.method === 'orchestration.workerList')?.params).toMatchObject({
      cursor: 'worker_cur_1',
      limit: 1,
      run: 'run_1'
    })

    const text = logged.at(-1) ?? ''
    expect(text).toContain('Repos (1):')
    expect(text).toContain('truncated: showing 1 of 2')
    expect(text).toContain('Worktrees (1):')
    expect(text).toContain('host=runtime:srv_1')
    expect(text).toContain('--on srv_1 --worktree id:repo_1::/wt/one')
    expect(text).toContain('not covered: local')
    expect(text).toContain('No active workers on this page.')
    expect(text).toContain('More: --workers-cursor worker_cur_2')
    expect(text).toContain('More: --items-cursor item_cur_2')
  })

  it('rejects empty --bot, propagates worker cursor invalid_argument, rejects unpaged worker replies, and rewrites warnings and worktree scope', async () => {
    const emptyBotCalls: string[] = []
    await expect(
      BOT_CONTEXT_HANDLERS['bot context']({
        flags: new Map<string, string | boolean>([['bot', '']]),
        client: makeClient(async (method) => {
          emptyBotCalls.push(method)
          return { id: '1', ok: true, result: {}, _meta: { runtimeId: 'rt_1' } }
        }),
        cwd: '/tmp',
        json: true
      })
    ).rejects.toThrow('--bot')
    expect(emptyBotCalls).toEqual([])

    const baseReplies = (method: string) => {
      if (method === 'repo.list') {
        return { id: '1', ok: true, result: { repos: [] }, _meta: { runtimeId: 'rt_1' } }
      }
      if (method === 'bots.items.list') {
        return {
          id: '3',
          ok: true,
          result: { botId: 'bot_1', botName: 'coord', items: [], counts: {} },
          _meta: { runtimeId: 'rt_1' }
        }
      }
      return undefined
    }

    // Rejected --workers-cursor propagates invalid_argument instead of emitting ok: true.
    await expect(
      BOT_CONTEXT_HANDLERS['bot context']({
        flags: new Map<string, string | boolean>([['workers-cursor', 'bad_cur']]),
        client: makeClient(async (method) => {
          const base = baseReplies(method)
          if (base) {
            return base
          }
          if (method === 'worktree.ps') {
            return {
              id: '2',
              ok: true,
              result: { worktrees: [], totalCount: 0, truncated: false },
              _meta: { runtimeId: 'rt_1' }
            }
          }
          throw new RuntimeClientError('invalid_argument', 'Unknown cursor bad_cur')
        }, true),
        cwd: '/tmp',
        json: true
      })
    ).rejects.toThrow('Unknown cursor bad_cur')

    // Unpaged worker reply with --limit drops worker rows with a warning and prints unavailable text;
    // absent hostScope shows unverifiable coverage, and truncated worktree.ps marks upper-bound total.
    const logged: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: string) => {
      logged.push(line)
    })

    await BOT_CONTEXT_HANDLERS['bot context']({
      flags: new Map<string, string | boolean>([['limit', '1']]),
      client: makeClient(async (method) => {
        const base = baseReplies(method)
        if (base) {
          return base
        }
        if (method === 'worktree.ps') {
          return {
            id: '2',
            ok: true,
            result: {
              worktrees: [
                {
                  worktreeId: 'repo_1::/wt/a',
                  repoId: 'repo_1',
                  repo: 'app',
                  hostId: 'local',
                  path: '/wt/a',
                  branch: 'feat/a',
                  isArchived: false,
                  isMainWorktree: false,
                  hasHostSidebarActivity: true,
                  parentWorktreeId: null,
                  childWorktreeIds: [],
                  displayName: 'a',
                  workspaceStatus: 'in-progress',
                  sortOrder: 0,
                  linkedIssue: null,
                  linkedPR: null,
                  linkedLinearIssue: null,
                  linkedGitLabMR: null,
                  linkedGitLabIssue: null,
                  comment: '',
                  isPinned: false,
                  isActive: true,
                  unread: false,
                  liveTerminalCount: 0,
                  hasAttachedPty: false,
                  lastOutputAt: null,
                  preview: '',
                  status: 'idle',
                  agents: []
                }
              ],
              totalCount: 201,
              truncated: true
            },
            _meta: { runtimeId: 'rt_1' }
          }
        }
        return {
          id: '4',
          ok: true,
          result: {
            workers: [
              {
                dispatchId: 'ctx_unbounded_1',
                taskId: 'task_1',
                runId: 'run_1',
                workerState: 'working',
                dispatchStatus: 'running',
                agentTerminalHandle: 'term_1',
                terminalState: 'active'
              }
            ],
            counts: { active: 1 }
          },
          _meta: { runtimeId: 'rt_1' }
        }
      }, true),
      cwd: '/tmp',
      json: false
    })

    const unpagedText = logged.at(-1) ?? ''
    expect(unpagedText).toContain('--worktree id:repo_1::/wt/a')
    expect(unpagedText).not.toContain('--on ')
    expect(unpagedText).toContain('of at most 201')
    expect(unpagedText).toContain('scope: unverifiable')
    expect(unpagedText).toContain('Workers unavailable (see Warnings).')
    expect(unpagedText).not.toContain('ctx_unbounded_1')

    // Filtering out a host's only row recomputes hostScope.hostIds, and worker-list --cursor warning is rewritten.
    await BOT_CONTEXT_HANDLERS['bot context']({
      flags: new Map<string, string | boolean>(),
      client: makeClient(async (method) => {
        const base = baseReplies(method)
        if (base) {
          return base
        }
        if (method === 'worktree.ps') {
          return {
            id: '2',
            ok: true,
            result: {
              worktrees: [
                {
                  worktreeId: 'bot::home',
                  repoId: 'bot',
                  repo: 'bot',
                  hostId: 'local',
                  path: '/bots/coord',
                  branch: '',
                  isArchived: false,
                  isMainWorktree: false,
                  hasHostSidebarActivity: false,
                  parentWorktreeId: null,
                  childWorktreeIds: [],
                  displayName: 'coord',
                  workspaceStatus: 'todo',
                  sortOrder: 0,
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
                },
                {
                  worktreeId: 'repo_1::/wt/ssh',
                  repoId: 'repo_1',
                  repo: 'app',
                  hostId: 'ssh:box',
                  path: '/wt/ssh',
                  branch: 'feat/ssh',
                  isArchived: false,
                  isMainWorktree: false,
                  hasHostSidebarActivity: true,
                  parentWorktreeId: null,
                  childWorktreeIds: [],
                  displayName: 'ssh',
                  workspaceStatus: 'in-progress',
                  sortOrder: 1,
                  linkedIssue: null,
                  linkedPR: null,
                  linkedLinearIssue: null,
                  linkedGitLabMR: null,
                  linkedGitLabIssue: null,
                  comment: '',
                  isPinned: false,
                  isActive: true,
                  unread: false,
                  liveTerminalCount: 0,
                  hasAttachedPty: false,
                  lastOutputAt: null,
                  preview: '',
                  status: 'idle',
                  agents: []
                }
              ],
              totalCount: 2,
              truncated: false,
              hostScope: { hostIds: ['local', 'ssh:box'], omittedHostIds: [] }
            },
            _meta: { runtimeId: 'rt_1' }
          }
        }
        return {
          id: '4',
          ok: true,
          result: {
            workers: [],
            counts: {},
            page: { hasMore: true, nextCursor: 'cur_next', total: 3 },
            warnings: [
              'Showing 1 of 3 Dispatches, newest first; more are on later pages. Follow page.nextCursor with --cursor.',
              'Showing the newest 1 of 2 workers on paired servers.',
              'Unrelated host notice.'
            ]
          },
          _meta: { runtimeId: 'rt_1' }
        }
      }, true),
      cwd: '/tmp',
      json: true
    })

    const filteredJson: {
      result: {
        worktrees: { hostScope?: { hostIds: string[]; omittedHostIds: string[] } }
        warnings?: string[]
      }
    } = JSON.parse(logged.at(-1) ?? '{}')
    expect(filteredJson.result.worktrees.hostScope).toEqual({
      hostIds: ['ssh:box'],
      omittedHostIds: []
    })
    expect(filteredJson.result.warnings).toEqual([
      'Showing 1 of 3 Dispatches, newest first; more are on later pages. Follow workers.nextCursor with --workers-cursor cur_next.',
      'Showing the newest 1 of 2 workers on paired servers. Pass --environment <server> (or `orca orchestration worker-list --on <server>`) to inspect more rows on a paired server.',
      'Unrelated host notice.'
    ])
  })
})
