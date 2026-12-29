import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { CodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import { openCodexThread } from '../threads/codex-structured-thread-open'
import { openCodexStructuredSession } from './codex-structured-session-start'

type Context = Parameters<typeof openCodexStructuredSession>[0]
type Call = {
  method: string
  params: Record<string, unknown> | undefined
  options?: { timeoutMs?: number | null }
}

const NOTION_URL = 'mcp_servers.notion.url'

const refusal = (method: string, name = 'notion') => {
  const text = `failed to load configuration: url is not supported for stdio\nin \`mcp_servers.${name}\``
  return new CodexAppServerRequestError(
    method,
    -32600,
    `codex app-server ${method} failed: ${text}`,
    text
  )
}

/**
 * `refuseUntilFitted` models a command server that conflicts with the thread's remote notion.
 */
function codexAppServer(
  loaded: Record<string, unknown> | null,
  refuseUntilFitted = false,
  answer?: (method: string, params: Record<string, unknown> | undefined) => unknown
) {
  const calls: Call[] = []
  const request = vi.fn(
    async (method: string, params?: Record<string, unknown>, options?: Call['options']) => {
      calls.push({ method, params, options })
      const own = await answer?.(method, params)
      if (own !== undefined) {
        return own
      }
      if (method === 'config/read') {
        if (!loaded) {
          throw new Error('config/read failed')
        }
        return { config: { mcp_servers: loaded } }
      }
      if (method === 'thread/start' || method === 'thread/resume') {
        const config = params?.config
        if (
          refuseUntilFitted &&
          typeof config === 'object' &&
          config !== null &&
          NOTION_URL in config
        ) {
          throw refusal(method)
        }
        const id = method === 'thread/resume' ? String(params?.threadId) : 'thread-new'
        return { thread: { id, turns: [] }, model: 'gpt', serviceTier: null }
      }
      return {}
    }
  )
  const connection = {
    closed: false,
    request,
    notify: vi.fn(),
    respond: vi.fn(),
    respondWithError: vi.fn(),
    close: vi.fn(async () => true)
  }
  return { connection, calls }
}

function context(
  connection: ReturnType<typeof codexAppServer>['connection'],
  resumeThreadId: string | null,
  extra: Record<string, unknown> = {}
) {
  const warn = vi.fn()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields an open reads
  const start = {
    input: { identity: { sessionId: 's1' }, fence: 1 },
    deps: { logger: { warn, error: vi.fn(), info: vi.fn() } },
    launch: {
      cwd: '/work',
      codexHome: '',
      resumeThreadId,
      visuals: { folder: '/scratch', skill: { skillsRoot: '/skills' } },
      threadConfig: { [NOTION_URL]: 'https://mcp.notion.com/mcp', web_search: 'live' },
      ...extra
    },
    account: undefined,
    sessions: new Map(),
    acquisitions: { assertCurrent: vi.fn(), deleteIfCurrent: vi.fn() },
    attempt: {
      acquisitionGeneration: 'g7',
      exitError: null,
      window: { appliedSettings: { observe: vi.fn() }, prompts: {}, drain: () => [] }
    },
    connection,
    translator: null,
    dispatchEchoes: {},
    subagentExecutions: {},
    setPrimaryThreadId: vi.fn(),
    forceCloseUnexpected: vi.fn()
  } as unknown as Context
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields an open reads
  const openInput = {
    sessionId: 's1',
    fence: 1,
    acquisitionGeneration: 'g7',
    signal: new AbortController().signal
  } as Parameters<typeof openCodexStructuredSession>[1]
  return { start, openInput, warn }
}

describe('a native chat Codex start with a bot’s tools', () => {
  it('never replaces an archived thread when it resumes again without a refused server', async () => {
    let resumes = 0
    const server = codexAppServer({}, false, (method) => {
      if (method === 'thread/resume') {
        resumes += 1
        // Archived; then, unarchived, the open refuses notion; then, opened again, no rollout.
        const text = [
          'thread thread-old is archived',
          'failed to load configuration: url is not supported for stdio\nin `mcp_servers.notion`',
          'no rollout found for thread id thread-old'
        ][Math.min(resumes, 3) - 1]
        throw new CodexAppServerRequestError(
          method,
          -32600,
          `codex app-server ${method} failed: ${text}`,
          text
        )
      }
      return undefined
    })
    const { start, openInput } = context(server.connection, 'thread-old', {
      supersedeIfUnsaved: true
    })
    await expect(openCodexStructuredSession(start, openInput)).rejects.toMatchObject({
      reason: 'savedConversationMissing'
    })
    expect(server.calls.map((call) => call.method)).toEqual(
      expect.arrayContaining(['thread/unarchive'])
    )
    // No replacement thread, so no link that supersedes the saved one.
    expect(server.calls.filter((call) => call.method === 'thread/start')).toEqual([])
    expect(start.setPrimaryThreadId).not.toHaveBeenCalled()
  })

  // Without them, a bot loses Orca's rules for good at the reopened chat's next compaction.
  it('gives a reopened thread its instructions, which Codex does not save', async () => {
    const server = codexAppServer({})
    await openCodexThread(
      server.connection,
      { cwd: '/work', resumeThreadId: 'thread-old', developerInstructions: 'You are Pip.' },
      null
    )
    expect(server.calls).toMatchObject([
      {
        method: 'thread/resume',
        params: { threadId: 'thread-old', developerInstructions: 'You are Pip.' }
      }
    ])
  })
})

describe('external active writer lock recovery via thread/fork', () => {
  const SOURCE_ID = '01a2c274-a19c-71b3-86b0-11d290a4eced'
  const FORK_ID = '01a2c274-bbbb-71b3-86b0-11d290a4eced'
  const SUFFIX = `2026/12/29/rollout-2026-12-29T12-00-00-${SOURCE_ID}.jsonl`

  const activeWriterError = (orcaOwnedWriter = false) =>
    new CodexAppServerRequestError(
      'thread/resume',
      -32600,
      `codex app-server thread/resume failed: thread ${SOURCE_ID} already has an active writer`,
      `thread ${SOURCE_ID} already has an active writer`,
      orcaOwnedWriter ? { orcaOwnedWriter: true } : undefined
    )

  async function withRollout(
    lines: readonly string[],
    run: (home: string, path: string) => Promise<void>
  ) {
    const home = await mkdtemp(join(tmpdir(), 'codex-ext-lock-'))
    const path = join(home, 'sessions', ...SUFFIX.split('/'))
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, `${lines.join('\n')}\n`, 'utf8')
    try {
      await run(home, path)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }

  it('forks an idle externally locked thread preserving model, provider and reasoning effort', async () => {
    const settled = [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-1' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1' } })
    ]
    await withRollout(settled, async (home, rolloutPath) => {
      const server = codexAppServer({}, false, (method) => {
        if (method === 'thread/resume') {
          throw activeWriterError(false)
        }
        if (method === 'thread/read') {
          return {
            thread: {
              id: SOURCE_ID,
              path: rolloutPath,
              model: 'gpt-5-custom',
              modelProvider: 'custom',
              reasoningEffort: 'low'
            }
          }
        }
        if (method === 'thread/turns/list') {
          return { data: [{ id: 'turn-1', status: 'completed' }], nextCursor: null }
        }
        if (method === 'thread/fork') {
          return {
            thread: { id: FORK_ID, path: rolloutPath.replace(SOURCE_ID, FORK_ID), turns: [] },
            model: 'gpt-5-custom',
            reasoningEffort: 'low',
            serviceTier: null
          }
        }
        return undefined
      })
      const opened = await openCodexThread(
        server.connection,
        { cwd: '/work', resumeThreadId: SOURCE_ID, rolloutHome: home },
        null
      )
      expect(opened.threadId).toBe(FORK_ID)
      expect(opened.forkedFromThreadId).toBe(SOURCE_ID)
      expect(server.calls.find((c) => c.method === 'thread/fork')?.params).toMatchObject({
        threadId: SOURCE_ID,
        model: 'gpt-5-custom',
        modelProvider: 'custom',
        config: { model_reasoning_effort: 'low' },
        excludeTurns: true,
        threadSource: 'user'
      })
    })
  })

  it('refuses without forking when the external writer is mid-turn (reported as interrupted by Codex)', async () => {
    const running = [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-2' } })
    ]
    await withRollout(running, async (home, rolloutPath) => {
      const server = codexAppServer({}, false, (method) => {
        if (method === 'thread/resume') {
          throw activeWriterError(false)
        }
        if (method === 'thread/read') {
          return { thread: { id: SOURCE_ID, path: rolloutPath } }
        }
        if (method === 'thread/turns/list') {
          return { data: [{ id: 'turn-2', status: 'interrupted' }], nextCursor: null }
        }
        return undefined
      })
      await expect(
        openCodexThread(
          server.connection,
          { cwd: '/work', resumeThreadId: SOURCE_ID, rolloutHome: home },
          null
        )
      ).rejects.toMatchObject({ reason: 'conversationOpenElsewhere' })
      expect(server.calls.some((c) => c.method === 'thread/fork')).toBe(false)
    })
  })

  it('deletes only the empty fork and refuses if an external turn starts between pre-check and fork', async () => {
    const settled = [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-1' } }),
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1' } })
    ]
    await withRollout(settled, async (home, rolloutPath) => {
      const server = codexAppServer({}, false, async (method) => {
        if (method === 'thread/resume') {
          throw activeWriterError(false)
        }
        if (method === 'thread/read') {
          return { thread: { id: SOURCE_ID, path: rolloutPath } }
        }
        if (method === 'thread/turns/list') {
          return { data: [{ id: 'turn-1', status: 'completed' }], nextCursor: null }
        }
        if (method === 'thread/fork') {
          await appendFile(
            rolloutPath,
            `${JSON.stringify({ type: 'event_msg', payload: { type: 'task_started', turn_id: 'turn-2' } })}\n`
          )
          return { thread: { id: FORK_ID, turns: [] }, model: 'gpt', serviceTier: null }
        }
        return {}
      })
      await expect(
        openCodexThread(
          server.connection,
          { cwd: '/work', resumeThreadId: SOURCE_ID, rolloutHome: home },
          null
        )
      ).rejects.toMatchObject({ reason: 'conversationOpenElsewhere' })
      expect(server.calls.filter((c) => c.method === 'thread/unsubscribe')).toMatchObject([
        { params: { threadId: FORK_ID } }
      ])
      expect(server.calls.filter((c) => c.method === 'thread/delete')).toMatchObject([
        { params: { threadId: FORK_ID } }
      ])
    })
  })

  it('never forks when the active writer belongs to another Orca chat', async () => {
    const settled = [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1' } })
    ]
    await withRollout(settled, async (home, rolloutPath) => {
      for (const mode of ['shared', 'separate'] as const) {
        const server = codexAppServer({}, false, (method) => {
          if (method === 'thread/resume') {
            throw activeWriterError(mode === 'shared')
          }
          if (method === 'thread/read') {
            return { thread: { id: SOURCE_ID, path: rolloutPath } }
          }
          return undefined
        })
        await expect(
          openCodexThread(
            server.connection,
            {
              cwd: '/work',
              resumeThreadId: SOURCE_ID,
              rolloutHome: home,
              heldByOtherSession: mode === 'separate'
            },
            null
          )
        ).rejects.toMatchObject({ reason: 'conversationOpenElsewhere' })
        expect(server.calls.some((c) => c.method === 'thread/fork')).toBe(false)
      }
    })
  })

  it('refuses without forking on truncated rollout lines, active thread metadata, or missing turn status', async () => {
    const truncated = [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1' } }),
      '{"type":"event_msg","payload":{"type":"task_star'
    ]
    await withRollout(truncated, async (home, rolloutPath) => {
      const server = codexAppServer({}, false, (method) => {
        if (method === 'thread/resume') {
          throw activeWriterError(false)
        }
        if (method === 'thread/read') {
          return { thread: { id: SOURCE_ID, path: rolloutPath } }
        }
        if (method === 'thread/turns/list') {
          return { data: [{ id: 'turn-1', status: 'completed' }], nextCursor: null }
        }
        return undefined
      })
      await expect(
        openCodexThread(
          server.connection,
          { cwd: '/work', resumeThreadId: SOURCE_ID, rolloutHome: home },
          null
        )
      ).rejects.toMatchObject({ reason: 'conversationOpenElsewhere' })
      expect(server.calls.some((c) => c.method === 'thread/fork')).toBe(false)
    })

    const settled = [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1' } })
    ]
    await withRollout(settled, async (home, rolloutPath) => {
      for (const variant of ['active', 'missing-status'] as const) {
        const server = codexAppServer({}, false, (method) => {
          if (method === 'thread/resume') {
            throw activeWriterError(false)
          }
          if (method === 'thread/read') {
            return {
              thread: {
                id: SOURCE_ID,
                path: rolloutPath,
                ...(variant === 'active' ? { status: { type: 'active' } } : {})
              }
            }
          }
          if (method === 'thread/turns/list') {
            return {
              data: [
                variant === 'active' ? { id: 'turn-1', status: 'completed' } : { id: 'turn-1' }
              ],
              nextCursor: null
            }
          }
          return undefined
        })
        await expect(
          openCodexThread(
            server.connection,
            { cwd: '/work', resumeThreadId: SOURCE_ID, rolloutHome: home },
            null
          )
        ).rejects.toMatchObject({ reason: 'conversationOpenElsewhere' })
        expect(server.calls.some((c) => c.method === 'thread/fork')).toBe(false)
      }
    })
  })

  it('deletes the empty fork and refuses when source switches rollout segments or another Orca session acquires it mid-fork', async () => {
    const settled = [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1' } })
    ]
    const REVERTED_SUFFIX = `2026/12/29/rollout-2026-12-29T12-05-00-${SOURCE_ID}_01a2c274-cccc-71b3-86b0-11d290a4eced.jsonl`
    await withRollout(settled, async (home, rolloutPath) => {
      const revertedPath = join(home, 'sessions', ...REVERTED_SUFFIX.split('/'))
      await writeFile(revertedPath, `${settled.join('\n')}\n`, 'utf8')
      let forked = false
      const server = codexAppServer({}, false, (method) => {
        if (method === 'thread/resume') {
          throw activeWriterError(false)
        }
        if (method === 'thread/read') {
          return { thread: { id: SOURCE_ID, path: forked ? revertedPath : rolloutPath } }
        }
        if (method === 'thread/turns/list') {
          return { data: [{ id: 'turn-1', status: 'completed' }], nextCursor: null }
        }
        if (method === 'thread/fork') {
          forked = true
          return { thread: { id: FORK_ID, turns: [] }, model: 'gpt', serviceTier: null }
        }
        return {}
      })
      await expect(
        openCodexThread(
          server.connection,
          { cwd: '/work', resumeThreadId: SOURCE_ID, rolloutHome: home },
          null
        )
      ).rejects.toMatchObject({ reason: 'conversationOpenElsewhere' })
      expect(server.calls.filter((c) => c.method === 'thread/delete')).toMatchObject([
        { params: { threadId: FORK_ID } }
      ])

      let acquiredByPeer = false
      const peerServer = codexAppServer({}, false, (method) => {
        if (method === 'thread/resume') {
          throw activeWriterError(false)
        }
        if (method === 'thread/read') {
          return { thread: { id: SOURCE_ID, path: rolloutPath } }
        }
        if (method === 'thread/turns/list') {
          return { data: [{ id: 'turn-1', status: 'completed' }], nextCursor: null }
        }
        if (method === 'thread/fork') {
          acquiredByPeer = true
          return { thread: { id: FORK_ID, turns: [] }, model: 'gpt', serviceTier: null }
        }
        return {}
      })
      await expect(
        openCodexThread(
          peerServer.connection,
          {
            cwd: '/work',
            resumeThreadId: SOURCE_ID,
            rolloutHome: home,
            heldByOtherSession: () => acquiredByPeer
          },
          null
        )
      ).rejects.toMatchObject({ reason: 'conversationOpenElsewhere' })
      expect(peerServer.calls.filter((c) => c.method === 'thread/delete')).toMatchObject([
        { params: { threadId: FORK_ID } }
      ])
    })
  })
})
