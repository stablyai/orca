import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { catchUpAcpHistory } from '../acp/history/acp-history-catch-up'
import type { AcpLoadHistoryFrame } from '../acp/history/acp-history-replay'
import { readTestJournalItems } from '../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { createTrackedJournalOpener } from '../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { createDeferredStructuredAgentSessionEventSink } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { testEventSinkLogging } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { VibeLiveUsage } from '../usage/mistral-vibe/live-usage'
import { VibeAppServerState } from './vibe-app-server-state'
import { replayVibeHistory } from './vibe-replay-history'
import {
  vibeObject,
  type VibeObject
} from '../native-chat/transcript-history/mistral-vibe/vibe-wire-values'
import { VIBE_DIALECT } from './vibe-dialect'

it('appends a paged external turn and a goal continuation once when reopening a Vibe journal', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-vibe-replay-'))
  const opener = createTrackedJournalOpener({ legacyInputs: true })
  const deferred = createDeferredStructuredAgentSessionEventSink(testEventSinkLogging())
  const sessionId = 'orca-vibe-chat',
    native = 'native-vibe'
  try {
    const journal = await opener.open({
      identity: {
        sessionId,
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'mistral-vibe',
        providerHandle: { transport: 'acp', agent: 'mistral-vibe', nativeId: native }
      },
      stateDirectory: home,
      now: () => 1000
    })
    deferred.bind({ journal, fence: 1, publish: () => {} })
    const message = (id: string, turnId: string, role: string, text: string) => ({
      type: 'message',
      id,
      turnId,
      role,
      content: [{ type: 'text', text }],
      createdAt: 1000,
      generationStatus: 'completed'
    })
    const rows: VibeObject[] = [
      message('input', 'one', 'user', 'First'),
      message('reply', 'one', 'assistant', 'Answer')
    ]
    const fail = (error: unknown) => {
      throw error
    }
    const replay = async () => {
      const frames: AcpLoadHistoryFrame[] = []
      const owner = new VibeAppServerState(
        new VibeLiveUsage(home, fail),
        (method, params) => frames.push({ method, params }),
        fail
      )
      await replayVibeHistory(
        owner,
        async (_method, params) => {
          const page = vibeObject(vibeObject(params).page)
          const end = page.cursor
            ? rows.findIndex((entry) => entry.id === page.cursor)
            : rows.length
          const start = Math.max(0, end - 2)
          return {
            items: rows.slice(start, end),
            nextCursor: page.direction === 'backward' && start > 0 ? rows[start]!.id : null
          }
        },
        native
      )
      const warnings: string[] = []
      await catchUpAcpHistory({
        frames,
        sessionId,
        providerSessionId: native,
        agent: 'mistral-vibe',
        dialect: VIBE_DIALECT,
        identity: 'prompt-id',
        sink: deferred.sink,
        assertCurrent: () => {},
        logger: {
          warn: (message, detail) =>
            warnings.push(
              message +
                JSON.stringify(detail, (_key, value) =>
                  value instanceof Error ? value.message : value
                )
            ),
          error: (message, detail) =>
            warnings.push(
              message +
                JSON.stringify(detail, (_key, value) =>
                  value instanceof Error ? value.message : value
                )
            )
        }
      })
      expect(warnings).toEqual([])
    }
    await replay()
    rows.push(
      {
        ...message('external', 'two', 'user', 'External prompt'),
        content: [
          { type: 'text', text: 'External prompt' },
          {
            type: 'image',
            attachment: { mimeType: 'image/png', source: { kind: 'inline', data: 'AQ==' } }
          },
          { type: 'resource', resource: { uri: 'fixture:note', text: 'Note' } },
          {
            type: 'image',
            attachment: {
              mimeType: 'image/png',
              source: { kind: 'file', path: '/fixture/diagram.png' }
            }
          }
        ]
      },
      message('steer', 'two', 'user', 'Steer'),
      message('second-reply', 'two', 'assistant', 'External answer')
    )
    const notice = {
      type: 'notice',
      id: 'notice',
      turnId: 'goal',
      detail: { kind: 'goal', event: 'continued' },
      createdAt: 2000
    }
    rows.push(
      notice,
      message('goal-steer', 'goal', 'user', 'Goal steer'),
      message('goal-reply', 'goal', 'assistant', 'Goal answer')
    )
    await replay()
    rows.push(message('later', 'goal', 'assistant', 'Later goal output'))
    await replay()
    const saved = await readTestJournalItems(journal)
    const goal = saved.find(
      (item) => item.body.kind === 'turn' && item.body.turnId === 'p:native-vibe:goal'
    )
    expect(goal?.body).toMatchObject({ replayedGoal: true, userItemId: goal?.itemId })
    expect(
      saved.flatMap((item) => (item.body.kind === 'message' ? [item.body.blocks] : []))
    ).toEqual([
      [{ type: 'text', text: 'First' }],
      [{ type: 'text', text: 'Answer' }],
      [
        { type: 'text', text: 'External prompt' },
        { type: 'image-ref', url: 'data:image/png;base64,AQ==' },
        { type: 'text', text: 'fixture:note\nNote' },
        { type: 'image-ref', path: '/fixture/diagram.png' }
      ],
      ...['Steer', 'External answer', 'Goal steer', 'Goal answer', 'Later goal output'].map(
        (text) => [{ type: 'text', text }]
      )
    ])
  } finally {
    deferred.close()
    await opener.closeAll()
    await rm(home, { recursive: true, force: true })
  }
})
