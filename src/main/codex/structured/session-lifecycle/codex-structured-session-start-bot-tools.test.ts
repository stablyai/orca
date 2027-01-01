import { appendFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { CodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import { unsavedCodexCopy } from '../threads/codex-external-lock-fork'
import { openCodexThread } from '../threads/codex-structured-thread-open'
import { openCodexStructuredSession } from './codex-structured-session-start'
import { createCodexAcquisitionAttempt } from '../acquisition/codex-structured-acquisition-lifecycle'
import { CodexAcquisitionRegistry } from './codex-structured-session-state'
import { acquireCodexStructuredSession } from '../acquisition/codex-structured-session-acquire'
import { codexProviderHandle } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'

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

  it.each([
    [
      'the default ChatGPT endpoint',
      { chatgpt_base_url: 'https://chatgpt.com/backend-api/' },
      true
    ],
    [
      'the default ChatGPT endpoint without a trailing slash',
      { chatgpt_base_url: 'https://chatgpt.com/backend-api' },
      true
    ],
    [
      'the FedRAMP ChatGPT endpoint',
      { chatgpt_base_url: 'https://gov.chatgpt.com/backend-api/' },
      true
    ],
    ['an openai_base_url override', { openai_base_url: 'https://proxy.example.test/v1' }, false],
    ['a chatgpt_base_url override', { chatgpt_base_url: 'https://proxy.example.test' }, false]
  ])('confirms the default OpenAI endpoint only with %s', async (_name, config, expected) => {
    const server = codexAppServer({}, false, (method) => {
      if (method === 'thread/start') {
        return { thread: { id: 'thread-new', turns: [] }, model: 'gpt', modelProvider: 'openai' }
      }
      if (method === 'config/read') {
        return { config }
      }
      return undefined
    })
    const opened = await openCodexThread(
      server.connection,
      { cwd: '/work', resumeThreadId: null },
      null
    )
    expect(opened.modelProviderDefaultEndpoint).toBe(expected)
  })

  it('leaves the OpenAI endpoint unconfirmed when config/read fails', async () => {
    const server = codexAppServer({}, false, (method) => {
      if (method === 'thread/start') {
        return { thread: { id: 'thread-new', turns: [] }, model: 'gpt', modelProvider: 'openai' }
      }
      if (method === 'config/read') {
        throw new Error('config/read failed')
      }
      return undefined
    })
    const opened = await openCodexThread(
      server.connection,
      { cwd: '/work', resumeThreadId: null },
      null
    )
    expect(opened.modelProviderDefaultEndpoint).toBeUndefined()
  })

  it('does not read config for a non-OpenAI model provider', async () => {
    const server = codexAppServer({}, false, (method) => {
      if (method === 'thread/start') {
        return { thread: { id: 'thread-new', turns: [] }, model: 'gpt', modelProvider: 'custom' }
      }
      return undefined
    })
    const opened = await openCodexThread(
      server.connection,
      { cwd: '/work', resumeThreadId: null },
      null
    )
    expect(opened.modelProviderDefaultEndpoint).toBeUndefined()
    expect(server.calls.filter((call) => call.method === 'config/read')).toEqual([])
  })
})

// A thread already loaded gets its older instructions back, so a claim here would leave the bot on
// an old SOUL.md and MEMORY.md after a compaction.
it.each([
  ['a new thread', null, {}, true],
  ['a thread resumed in its own new process', 'thread-1', {}, true],
  ['a new thread on a shared server', null, { sharedServer: true }, true],
  ['a thread resumed on a shared server', 'thread-1', { sharedServer: true }, false],
  ['a process kept over a restart', 'thread-1', { relay: { reattached: true } }, false],
  ['a kept run on a shared server', 'thread-1', { relay: { rebuilt: true } }, false]
])('says whether a compaction restores this launch: %s', async (_name, resumed, on, restores) => {
  const { connection } = codexAppServer({})
  const { start, openInput } = context(connection, resumed)
  const nothing = { endedWork: () => {}, openWork: () => {}, releaseOutput: async () => {} }
  Object.assign(start, { sharedServer: 'sharedServer' in on })
  Object.assign(connection, 'relay' in on ? { relay: { ...on.relay, ...nothing } } : {})
  const opened = await openCodexStructuredSession(start, openInput)
  expect(opened.promptAfterCompaction).toBe(restores ? 'opening-or-launch' : undefined)
})

describe('external active writer lock recovery via thread/fork', () => {
  const SOURCE_ID = '01a2c274-a19c-71b3-86b0-11d290a4eced'
  const FORK_ID = '01a2c274-bbbb-71b3-86b0-11d290a4eced'
  const SUFFIX = `2026/12/29/rollout-2026-12-29T12-00-00-${SOURCE_ID}.jsonl`

  const activeWriterError = () =>
    new CodexAppServerRequestError(
      'thread/resume',
      -32600,
      `codex app-server thread/resume failed: thread ${SOURCE_ID} already has an active writer`,
      `thread ${SOURCE_ID} already has an active writer`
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
          throw activeWriterError()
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
        lastTurnId: 'turn-1',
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
          throw activeWriterError()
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
          throw activeWriterError()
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
      expect(server.calls.filter((c) => c.method === 'thread/delete')).toMatchObject([
        { params: { threadId: FORK_ID } }
      ])
    })
  })

  it.each([
    ['another Orca chat holds it', { held: true }, false],
    ['a rewind of it is not settled', { launch: { rewindPending: true } }, false],
    ['its server is shared', { sharedServer: true }, false],
    ['only another app holds it', {}, true]
  ])('continues a locked thread in a copy only when safe: %s', async (_name, on, copies) => {
    const settled = [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1' } })
    ]
    await withRollout(settled, async (home, rolloutPath) => {
      const server = codexAppServer({}, false, (method) => {
        if (method === 'thread/resume') {
          throw activeWriterError()
        }
        if (method === 'thread/read') {
          return { thread: { id: SOURCE_ID, path: rolloutPath } }
        }
        if (method === 'thread/turns/list') {
          return { data: [{ id: 'turn-1', status: 'completed' }], nextCursor: null }
        }
        if (method === 'thread/fork') {
          return { thread: { id: FORK_ID, turns: [] }, model: 'gpt', serviceTier: null }
        }
        return undefined
      })
      const { start, openInput } = context(server.connection, SOURCE_ID, {
        codexHome: home,
        ...('launch' in on ? on.launch : {})
      })
      Object.assign(start, { sharedServer: 'sharedServer' in on })
      if ('held' in on) {
        Object.assign(start.acquisitions, { holdsThread: () => true })
      }
      const opening = openCodexStructuredSession(start, openInput)
      await (copies
        ? expect(opening).resolves.toMatchObject({ linkNotice: 'continued-in-copy' })
        : expect(opening).rejects.toMatchObject({ reason: 'conversationOpenElsewhere' }))
      expect(server.calls.some((c) => c.method === 'thread/fork')).toBe(copies)
    })
  })

  it('sees another chat on the same thread from the first step of its start, and refuses both', () => {
    const acquisitions = new CodexAcquisitionRegistry()
    const resolveLaunch = () => new Promise<never>(() => {})
    for (const sessionId of ['a', 'b']) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields a start reads before its launch resolves
      void acquireCodexStructuredSession({
        input: {
          identity: { sessionId, providerHandle: codexProviderHandle(SOURCE_ID) },
          fence: 1
        },
        deps: { resolveLaunch },
        sessions: new Map(),
        acquisitions
      } as unknown as Parameters<typeof acquireCodexStructuredSession>[0]).catch(() => undefined)
    }
    const [a, b] = [acquisitions.get('a')!, acquisitions.get('b')!]
    expect(acquisitions.holdsThread(SOURCE_ID, b)).toBe(true)
    // A stopped start counts until its server is gone, and `a` stays refused after that.
    b.cancelled = true
    expect(acquisitions.holdsThread(SOURCE_ID, createCodexAcquisitionAttempt())).toBe(true)
    b.exitProven = true
    expect(acquisitions.holdsThread(SOURCE_ID, a)).toBe(true)
  })

  it('either saves a copy or deletes it, never both', async () => {
    const deletions: string[] = []
    const copy = () =>
      unsavedCodexCopy(async () => {
        deletions.push('deleted')
      })
    const saved = copy()
    expect(saved.claim()).toBe(true)
    await saved.discardOnClose()
    expect(deletions).toEqual([])
    const closed = copy()
    const closing = closed.discardOnClose()
    expect(closed.claim()).toBe(false)
    await closing
    expect(deletions).toEqual(['deleted'])
  })

  it('deletes a copy that is missing a turn, or whose start was stopped while Codex made it', async () => {
    const settled = [
      JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete', turn_id: 'turn-1' } })
    ]
    await withRollout(settled, async (home, rolloutPath) => {
      for (const variant of ['missing-turn', 'stopped'] as const) {
        let stopped: Promise<void> | undefined
        let discard: (() => Promise<void>) | undefined
        const server = codexAppServer({}, false, (method, params) => {
          if (method === 'thread/resume') {
            throw activeWriterError()
          }
          if (method === 'thread/read') {
            return { thread: { id: SOURCE_ID, path: rolloutPath } }
          }
          if (method === 'thread/turns/list') {
            const whole = [{ id: 'turn-0' }, { id: 'turn-1', status: 'completed' }]
            const short = variant === 'missing-turn' && params?.threadId === FORK_ID
            const data = short ? whole.slice(1) : whole
            return { data: params?.sortDirection === 'desc' ? data.toReversed() : data }
          }
          if (method === 'thread/fork') {
            return new Promise((resolve) =>
              setImmediate(() => {
                stopped = variant === 'stopped' ? discard?.() : undefined
                resolve({ thread: { id: FORK_ID, turns: [] }, model: 'gpt', serviceTier: null })
              })
            )
          }
          return {}
        })
        await expect(
          openCodexThread(
            server.connection,
            {
              cwd: '/work',
              resumeThreadId: SOURCE_ID,
              rolloutHome: home,
              onForkSent: (next) => {
                discard = next
              }
            },
            null
          )
        ).rejects.toMatchObject({ reason: 'conversationOpenElsewhere' })
        await stopped
        expect(server.calls.filter((c) => c.method === 'thread/delete')).toMatchObject([
          { params: { threadId: FORK_ID } }
        ])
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
          throw activeWriterError()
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
            throw activeWriterError()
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
          throw activeWriterError()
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
          throw activeWriterError()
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
