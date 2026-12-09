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
})
