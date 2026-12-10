import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentSessionTurnActivity } from '../../shared/agent-session/agent-session-wire'
import { selectStructuredAgentTurnActivity } from '../../shared/native-chat/transcript/turns/native-chat-turn-activity'
import { describeNativeChatRetryStatus } from '../../shared/native-chat/transcript/turns/native-chat-retry-status'
import { describeNativeChatActiveTurnLabel } from '../../shared/native-chat/transcript/turns/native-chat-turn-status'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp/acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from '../acp/timeline/acp-timeline-translator'
import { createProviderTimelineAssembler } from '../native-chat/agent-session-timeline/provider-timeline-assembler'
import { readAppendedLines } from './antigravity-brain-paths'
import { createAntigravityRetryLogObserver } from './antigravity-retry-log-observer'

const BASE_TIME = 1_700_000_000_000

const tempDirs: string[] = []

afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function makeTempLogDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'orca-agy-retry-'))
  tempDirs.push(dir)
  return dir
}

describe('Antigravity 503 retry log observer and timeline state', () => {
  it('seeds at EOF, publishes live retry countdown on 503 backoff, updates on subsequent attempts, and clears when streaming resumes', async () => {
    const logDir = await makeTempLogDir()
    const logFile = join(logDir, 'acp-server-20261209_155040-12828.log')
    // Pre-existing historical retry line must not be replayed after seeding at EOF.
    await writeFile(
      logFile,
      'I1209 15:50:58.686486     568 run.go:308] Run: attempt 1 failed (transport error (Unavailable, HTTP 503): No capacity available for model gemini-4-neon-medium on the server: UNAVAILABLE (code 503): No capacity available for model gemini-4-neon-medium on the server), retrying in 4s\n'
    )

    let currentTime = BASE_TIME
    const activities: (AgentSessionTurnActivity | null)[] = []
    const translator = new AcpTimelineTranslator({
      sessionId: 'agy-session-1',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    const assembler = createProviderTimelineAssembler({
      sink: {
        tryAppendTransition: () => ({ accepted: true }),
        setActivity: (activity) => {
          activities.push(activity)
        }
      },
      sessionId: 'chat-1',
      agent: 'antigravity',
      generation: 'gen-1',
      namespace: 'agy-session-1'
    })
    const apply = (events: ReturnType<AcpTimelineTranslator['notification']>) => {
      for (const event of events) {
        assembler.apply(event)
      }
    }

    const observer = createAntigravityRetryLogObserver(
      {
        launch: { args: [], env: {} },
        providerSessionId: 'agy-session-1',
        pid: () => 12828,
        emit: (method, params) => apply(translator.notification(method, params, currentTime)),
        now: () => currentTime
      },
      { logDir, pollMs: 60_000 }
    )
    await observer.readyForTest

    try {
      apply(translator.openPrompt('msg-1', currentTime).events)
      activities.length = 0
      observer.onTurnChange?.(assembler.openTurnId)
      await observer.flushForTest()
      expect(activities).toEqual([])

      currentTime = BASE_TIME + 2_000
      await appendFile(
        logFile,
        'I1209 15:52:53.168211     568 run.go:308] Run: attempt 1 failed (transport error (Unavailable, HTTP 503): No capacity available for model gemini-4-neon-medium on the server: UNAVAILABLE (code 503): No capacity available for model gemini-4-neon-medium on the server), retrying in 5.868223247s\n'
      )
      await observer.flushForTest()

      expect(activities).toHaveLength(1)
      const first = activities[0]!
      expect(first.retry).toEqual({
        kind: 'server_error',
        attempt: 1,
        retryAt: BASE_TIME + 2_000 + 5_868,
        rawMessage: 'HTTP 503: No capacity available for model gemini-4-neon-medium on the server'
      })

      // Verify downstream UI selector & status formatting reuse Orca's native retry status line.
      const turnActivity = selectStructuredAgentTurnActivity([], first.turnId, first)
      expect(turnActivity?.retry).toEqual(first.retry)
      const label = describeNativeChatActiveTurnLabel({
        activityText: turnActivity?.text,
        retry: turnActivity?.retry,
        thinking: true
      })
      expect(label.source).toBe('retry')
      if (label.source === 'retry') {
        expect(describeNativeChatRetryStatus(label.retry, 6)).toEqual({
          key: 'serverBusyRetryingIn',
          duration: '6s'
        })
      }

      // Subsequent backoff attempt updates the countdown target.
      currentTime = BASE_TIME + 8_000
      await appendFile(
        logFile,
        'I1209 15:52:59.261372     568 run.go:308] Run: attempt 2 failed (transport error (Unavailable, HTTP 503): No capacity available for model gemini-4-neon-medium on the server: UNAVAILABLE (code 503): No capacity available for model gemini-4-neon-medium on the server), retrying in 1m0.72234527s\n'
      )
      await observer.flushForTest()
      expect(activities).toHaveLength(2)
      expect(activities[1]?.retry?.attempt).toBe(2)
      expect(activities[1]?.retry?.retryAt).toBe(BASE_TIME + 8_000 + 60_722)

      // Streaming resumption clears live retry activity immediately.
      currentTime = BASE_TIME + 69_000
      apply(
        translator.notification(
          'session/update',
          {
            sessionId: 'agy-session-1',
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'Back online.' }
            }
          },
          currentTime
        )
      )
      expect(activities.at(-1)).toBeNull()
    } finally {
      observer.dispose()
      assembler.dispose()
    }
  })

  it('clears retry activity when the turn ends without streaming recovery', async () => {
    const logDir = await makeTempLogDir()
    const logFile = join(logDir, 'acp-server-20261209_155040-22222.log')
    let currentTime = BASE_TIME
    const activities: (AgentSessionTurnActivity | null)[] = []
    const translator = new AcpTimelineTranslator({
      sessionId: 'agy-session-2',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    const assembler = createProviderTimelineAssembler({
      sink: {
        tryAppendTransition: () => ({ accepted: true }),
        setActivity: (activity) => {
          activities.push(activity)
        }
      },
      sessionId: 'chat-2',
      agent: 'antigravity',
      generation: 'gen-2',
      namespace: 'agy-session-2'
    })
    const apply = (events: ReturnType<AcpTimelineTranslator['notification']>) => {
      for (const event of events) {
        assembler.apply(event)
      }
    }

    const observer = createAntigravityRetryLogObserver(
      {
        launch: { args: [], env: {} },
        providerSessionId: 'agy-session-2',
        pid: () => 22222,
        emit: (method, params) => apply(translator.notification(method, params, currentTime)),
        now: () => currentTime
      },
      { logDir, pollMs: 60_000 }
    )
    await observer.readyForTest

    try {
      apply(translator.openPrompt('msg-2', currentTime).events)
      activities.length = 0
      observer.onTurnChange?.(assembler.openTurnId)
      await writeFile(
        logFile,
        'I1209 15:52:53.168211     568 run.go:308] Run: attempt 1 failed (transport error (Unavailable, HTTP 503): No capacity available for model gemini-4-neon-medium on the server), retrying in 6s\n'
      )
      await observer.flushForTest()
      expect(activities).toHaveLength(1)
      expect(activities[0]?.retry?.kind).toBe('server_error')

      apply(translator.promptResult('msg-2', { stopReason: 'cancelled' }, currentTime + 2_000))
      observer.onTurnChange?.(assembler.openTurnId)
      expect(activities.at(-1)).toBeNull()
    } finally {
      observer.dispose()
      assembler.dispose()
    }
  })

  it('preserves retry activity on background-only tool updates and clears on foreground output', async () => {
    const logDir = await makeTempLogDir()
    const logFile = join(logDir, 'acp-server-20261209_155040-33333.log')
    await writeFile(logFile, '')
    let currentTime = BASE_TIME
    const activities: (AgentSessionTurnActivity | null)[] = []
    const translator = new AcpTimelineTranslator({
      sessionId: 'agy-session-3',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    const assembler = createProviderTimelineAssembler({
      sink: {
        tryAppendTransition: () => ({ accepted: true }),
        setActivity: (activity) => {
          activities.push(activity)
        }
      },
      sessionId: 'chat-3',
      agent: 'antigravity',
      generation: 'gen-3',
      namespace: 'agy-session-3'
    })
    const apply = (events: ReturnType<AcpTimelineTranslator['notification']>) => {
      for (const event of events) {
        assembler.apply(event)
      }
    }
    const observer = createAntigravityRetryLogObserver(
      {
        launch: { args: [], env: {} },
        providerSessionId: 'agy-session-3',
        pid: () => 33333,
        emit: (method, params) => apply(translator.notification(method, params, currentTime)),
        now: () => currentTime
      },
      { logDir, pollMs: 60_000 }
    )
    const unbindOutput = translator.failures.onSubstantiveOutput(() =>
      observer.onSubstantiveOutput?.()
    )
    await observer.readyForTest

    try {
      apply(translator.openPrompt('msg-3', currentTime).events)
      observer.onTurnChange?.(assembler.openTurnId)
      // Start an execute tool call, then advance past it so it moves to background.
      apply(
        translator.notification(
          'session/update',
          {
            sessionId: 'agy-session-3',
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'exec-bg-1',
              title: 'Run long build',
              kind: 'execute',
              status: 'in_progress'
            }
          },
          currentTime + 100
        )
      )
      apply(
        translator.notification(
          'session/update',
          {
            sessionId: 'agy-session-3',
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'Continuing while build runs.' }
            }
          },
          currentTime + 200
        )
      )
      expect(translator.isSyntheticBackgroundTask('exec-bg-1')).toBe(true)
      await observer.flushForTest()
      activities.length = 0

      // Model hits 503 backoff while the backgrounded command is still running.
      currentTime = BASE_TIME + 1_000
      await appendFile(
        logFile,
        'I1209 15:52:53.168211     568 run.go:308] Run: attempt 1 failed (transport error (Unavailable, HTTP 503): No capacity available), retrying in 8s\n'
      )
      await observer.flushForTest()
      expect(activities).toHaveLength(1)
      expect(activities[0]?.retry?.attempt).toBe(1)

      // Backgrounded command completes during backoff: retry countdown must stay active.
      apply(
        translator.notification(
          'session/update',
          {
            sessionId: 'agy-session-3',
            update: {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'exec-bg-1',
              status: 'completed'
            }
          },
          currentTime + 500
        )
      )
      expect(activities).toHaveLength(1)

      // Foreground tool call resumes: retry countdown clears immediately.
      apply(
        translator.notification(
          'session/update',
          {
            sessionId: 'agy-session-3',
            update: {
              sessionUpdate: 'tool_call',
              toolCallId: 'fg-read-1',
              title: 'Read file',
              kind: 'read',
              status: 'in_progress'
            }
          },
          currentTime + 1_000
        )
      )
      expect(activities.at(-1)).toBeNull()
    } finally {
      unbindOutput()
      observer.dispose()
      assembler.dispose()
    }
  })

  it('ignores empty text chunks and clears retry activity on nonempty text or non-text chunks', async () => {
    const logDir = await makeTempLogDir()
    const logFile = join(logDir, 'acp-server-20261209_155040-44444.log')
    await writeFile(logFile, '')
    let currentTime = BASE_TIME
    const activities: (AgentSessionTurnActivity | null)[] = []
    const translator = new AcpTimelineTranslator({
      sessionId: 'agy-session-4',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    const assembler = createProviderTimelineAssembler({
      sink: {
        tryAppendTransition: () => ({ accepted: true }),
        setActivity: (activity) => {
          activities.push(activity)
        }
      },
      sessionId: 'chat-4',
      agent: 'antigravity',
      generation: 'gen-4',
      namespace: 'agy-session-4'
    })
    const apply = (events: ReturnType<AcpTimelineTranslator['notification']>) => {
      for (const event of events) {
        assembler.apply(event)
      }
    }
    const observer = createAntigravityRetryLogObserver(
      {
        launch: { args: [], env: {} },
        providerSessionId: 'agy-session-4',
        pid: () => 44444,
        emit: (method, params) => apply(translator.notification(method, params, currentTime)),
        now: () => currentTime
      },
      { logDir, pollMs: 60_000 }
    )
    await observer.readyForTest

    try {
      apply(translator.openPrompt('msg-4', currentTime).events)
      activities.length = 0
      observer.onTurnChange?.(assembler.openTurnId)

      await appendFile(
        logFile,
        'I1209 15:52:53.168211     568 run.go:308] Run: attempt 1 failed (transport error (Unavailable, HTTP 503): No capacity available), retrying in 5s\n'
      )
      await observer.flushForTest()
      expect(activities).toHaveLength(1)

      // Empty assistant and thought chunks must not clear retry activity.
      apply(
        translator.notification(
          'session/update',
          {
            sessionId: 'agy-session-4',
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: '' }
            }
          },
          currentTime + 100
        )
      )
      apply(
        translator.notification(
          'session/update',
          {
            sessionId: 'agy-session-4',
            update: {
              sessionUpdate: 'agent_thought_chunk',
              content: { type: 'text', text: '' }
            }
          },
          currentTime + 200
        )
      )
      expect(activities).toHaveLength(1)

      // Non-text content chunk clears retry activity.
      apply(
        translator.notification(
          'session/update',
          {
            sessionId: 'agy-session-4',
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'image', data: 'AA==', mimeType: 'image/png' }
            }
          },
          currentTime + 300
        )
      )
      expect(activities.at(-1)).toBeNull()

      // Nonempty text chunk also clears a subsequent retry.
      currentTime = BASE_TIME + 5_000
      await appendFile(
        logFile,
        'I1209 15:52:59.168211     568 run.go:308] Run: attempt 2 failed (transport error (Unavailable, HTTP 503): No capacity available), retrying in 9s\n'
      )
      await observer.flushForTest()
      expect(activities.at(-1)?.retry?.attempt).toBe(2)

      apply(
        translator.notification(
          'session/update',
          {
            sessionId: 'agy-session-4',
            update: {
              sessionUpdate: 'agent_thought_chunk',
              content: { type: 'text', text: 'Thinking again' }
            }
          },
          currentTime + 100
        )
      )
      expect(activities.at(-1)).toBeNull()
    } finally {
      observer.dispose()
      assembler.dispose()
    }
  })

  it('retains a retry observation read while pause() occurs mid-I/O and emits it on resume()', async () => {
    const logDir = await makeTempLogDir()
    const logFile = join(logDir, 'acp-server-20261209_155040-55555.log')
    await writeFile(logFile, '')

    const readStarted = Promise.withResolvers<void>()
    const releaseRead = Promise.withResolvers<void>()
    let interceptNextRead = false
    const emitted: unknown[] = []

    const observer = createAntigravityRetryLogObserver(
      {
        launch: { args: [], env: {} },
        providerSessionId: 'agy-session-5',
        pid: () => 55555,
        emit: (_method, params) => emitted.push(params),
        now: () => BASE_TIME
      },
      {
        logDir,
        pollMs: 60_000,
        readLines: async (filePath, tail) => {
          const lines = await readAppendedLines(filePath, tail)
          if (interceptNextRead) {
            interceptNextRead = false
            readStarted.resolve()
            await releaseRead.promise
          }
          return lines
        }
      }
    )
    await observer.readyForTest

    try {
      observer.onTurnChange?.('turn-5')
      await observer.flushForTest()

      await appendFile(
        logFile,
        'I1209 15:52:53.168211     568 run.go:308] Run: attempt 1 failed (transport error (Unavailable, HTTP 503): No capacity available), retrying in 7s\n'
      )
      interceptNextRead = true
      const pollPromise = observer.flushForTest()
      await readStarted.promise

      // Backpressure pauses while readAppendedLines is awaiting I/O.
      observer.pause?.()
      releaseRead.resolve()
      await pollPromise
      expect(emitted).toEqual([])

      // Resuming the same turn emits the retained retry instead of losing it.
      observer.resume?.()
      expect(emitted).toHaveLength(1)
      expect(emitted[0]).toMatchObject({
        sessionId: 'agy-session-5',
        retry: { attempt: 1, delayMs: 7_000, status: 503 }
      })
    } finally {
      observer.dispose()
    }
  })

  it('does not restore a stale retry after recovery output, but preserves retries logged after output', async () => {
    const logDir = await makeTempLogDir()
    const logFile = join(logDir, 'acp-server-20261209_155040-66666.log')
    await writeFile(logFile, '')

    let currentTime = BASE_TIME
    const activities: (AgentSessionTurnActivity | null)[] = []
    const translator = new AcpTimelineTranslator({
      sessionId: 'agy-session-6',
      dialect: ANTIGRAVITY_ACP_DIALECT,
      agentName: 'Antigravity'
    })
    const assembler = createProviderTimelineAssembler({
      sink: {
        tryAppendTransition: () => ({ accepted: true }),
        setActivity: (activity) => {
          activities.push(activity)
        }
      },
      sessionId: 'chat-6',
      agent: 'antigravity',
      generation: 'gen-6',
      namespace: 'agy-session-6'
    })
    const apply = (events: ReturnType<AcpTimelineTranslator['notification']>) => {
      for (const event of events) {
        assembler.apply(event)
      }
    }
    const observer = createAntigravityRetryLogObserver(
      {
        launch: { args: [], env: {} },
        providerSessionId: 'agy-session-6',
        pid: () => 66666,
        emit: (method, params) => apply(translator.notification(method, params, currentTime)),
        now: () => currentTime
      },
      { logDir, pollMs: 60_000 }
    )
    const unbindOutput = translator.failures.onSubstantiveOutput(() =>
      observer.onSubstantiveOutput?.()
    )
    await observer.readyForTest

    try {
      apply(translator.openPrompt('msg-6', currentTime).events)
      activities.length = 0
      observer.onTurnChange?.(assembler.openTurnId)
      await observer.flushForTest()

      // Backpressure delays polling while a retry occurs, then streaming recovers before resume.
      observer.pause?.()
      await appendFile(
        logFile,
        'I1209 15:52:53.168211     568 run.go:308] Run: attempt 1 failed (transport error (Unavailable, HTTP 503): No capacity available), retrying in 4s\n'
      )
      apply(
        translator.notification(
          'session/update',
          {
            sessionId: 'agy-session-6',
            update: {
              sessionUpdate: 'agent_message_chunk',
              content: { type: 'text', text: 'Streaming recovered.' }
            }
          },
          currentTime + 4_500
        )
      )
      observer.resume?.()
      await observer.flushForTest()
      expect(activities).toEqual([])

      // A subsequent retry occurring after the recovery output is still reported.
      currentTime = BASE_TIME + 10_000
      await appendFile(
        logFile,
        'I1209 15:53:03.168211     568 run.go:308] Run: attempt 1 failed (transport error (Unavailable, HTTP 503): No capacity available), retrying in 6s\n'
      )
      await observer.flushForTest()
      expect(activities).toHaveLength(1)
      expect(activities[0]?.retry).toMatchObject({
        attempt: 1,
        retryAt: BASE_TIME + 10_000 + 6_000
      })
    } finally {
      unbindOutput()
      observer.dispose()
      assembler.dispose()
    }
  })

  it('scopes unread retries and in-flight poll completions to their originating turn', async () => {
    const logDir = await makeTempLogDir()
    const logFile = join(logDir, 'acp-server-20261209_155040-77777.log')
    await writeFile(logFile, '')

    const readStarted = Promise.withResolvers<void>()
    const releaseRead = Promise.withResolvers<void>()
    let interceptNextRead = false
    const emitted: unknown[] = []

    const observer = createAntigravityRetryLogObserver(
      {
        launch: { args: [], env: {} },
        providerSessionId: 'agy-session-7',
        pid: () => 77777,
        emit: (_method, params) => emitted.push(params),
        now: () => BASE_TIME
      },
      {
        logDir,
        pollMs: 60_000,
        readLines: async (filePath, tail) => {
          const lines = await readAppendedLines(filePath, tail)
          if (interceptNextRead) {
            interceptNextRead = false
            readStarted.resolve()
            await releaseRead.promise
          }
          return lines
        }
      }
    )
    await observer.readyForTest

    try {
      // Part 1: Unread retry logged in turn A must not leak into turn B.
      observer.onTurnChange?.('turn-A')
      await observer.flushForTest()
      await appendFile(
        logFile,
        'I1209 15:52:53.168211     568 run.go:308] Run: attempt 1 failed (transport error (Unavailable, HTTP 503): No capacity available), retrying in 4s\n'
      )
      observer.onTurnChange?.(null)
      observer.onTurnChange?.('turn-B')
      await observer.flushForTest()
      expect(emitted).toEqual([])

      // Part 2: In-flight poll started in turn B must not emit after switching to turn C.
      await appendFile(
        logFile,
        'I1209 15:52:58.168211     568 run.go:308] Run: attempt 1 failed (transport error (Unavailable, HTTP 503): No capacity available), retrying in 5s\n'
      )
      interceptNextRead = true
      const pollPromise = observer.flushForTest()
      await readStarted.promise

      observer.onTurnChange?.('turn-C')
      releaseRead.resolve()
      await pollPromise
      await observer.flushForTest()
      expect(emitted).toEqual([])

      // A new retry logged in turn C itself still emits.
      await appendFile(
        logFile,
        'I1209 15:53:05.168211     568 run.go:308] Run: attempt 1 failed (transport error (Unavailable, HTTP 503): No capacity available), retrying in 9s\n'
      )
      await observer.flushForTest()
      expect(emitted).toHaveLength(1)
      expect(emitted[0]).toMatchObject({
        sessionId: 'agy-session-7',
        retry: { attempt: 1, delayMs: 9_000, status: 503 }
      })
    } finally {
      observer.dispose()
    }
  })
})
