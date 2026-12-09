import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { catchUpAcpHistory } from '../acp/history/acp-history-catch-up'
import type { AcpLoadHistoryFrame } from '../acp/history/acp-history-replay'
import { readTestJournalItems } from '../native-chat/agent-session-journal/journal-observation.test-support'
import { createTrackedJournalOpener } from '../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { createDeferredStructuredAgentSessionEventSink } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { testEventSinkLogging } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { VibeLiveUsage } from '../mistral-vibe-analytics/live-usage'
import { VibeAppServerState } from './vibe-app-server-state'
import { replayVibeHistory } from './vibe-replay-history'
import type { VibeObject } from './vibe-wire-values'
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
          const cursor =
            typeof params === 'object' &&
            params &&
            'page' in params &&
            params.page &&
            typeof params.page === 'object' &&
            'cursor' in params.page
              ? params.page.cursor
              : undefined
          return cursor
            ? { items: rows.slice(2) }
            : { items: rows.slice(0, 2), nextCursor: 'second-page' }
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
      message('external', 'two', 'user', 'External prompt'),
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
    rows.push(notice, message('goal-reply', 'goal', 'assistant', 'Goal answer'))
    await replay()
    await replay()
    const saved = await readTestJournalItems(journal)
    expect(
      saved.flatMap((item) =>
        item.body.kind === 'message'
          ? item.body.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : []))
          : []
      )
    ).toEqual(['First', 'Answer', 'External prompt', 'Steer', 'External answer', 'Goal answer'])
  } finally {
    deferred.close()
    await opener.closeAll()
    await rm(home, { recursive: true, force: true })
  }
})
