import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { AcpStructuredLane } from '../acp/journal/acp-structured-lane'
import { readTestJournalItems } from '../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { createTrackedJournalOpener } from '../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { providerTimelineSink } from '../native-chat/agent-session-timeline/provider-timeline-plan'
import { testEventSinkLogging } from '../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { createDeferredStructuredAgentSessionEventSink } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { VibeLiveUsage } from '../mistral-vibe-analytics/live-usage'
import { handleVibeNotification } from './vibe-app-server-events'
import { VibeAppServerState } from './vibe-app-server-state'
import { VIBE_DIALECT } from './vibe-dialect'

// #62274: a 128 KiB reply rewrote its journal row for all 2,048 provider appends.
it('persists the opening, first text and terminal revision across a burst of Vibe appends', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'vibe-stream-'))
  const opener = createTrackedJournalOpener()
  const sessionId = 'orca-session'
  const native = 'vibe-session'
  const logging = testEventSinkLogging(sessionId)
  const sink = createDeferredStructuredAgentSessionEventSink(logging)
  const fail = (reason: unknown): never => {
    throw new Error(String(reason))
  }
  const lane = new AcpStructuredLane({
    ...logging,
    agent: 'mistral-vibe',
    agentName: 'Vibe',
    providerSessionId: native,
    dialect: VIBE_DIALECT,
    generation: 'run',
    sink: providerTimelineSink(sink.sink)!,
    onInputAccepted() {},
    onFailed: fail
  })
  const clock = vi.spyOn(performance, 'now').mockReturnValue(0)
  try {
    const journal = await opener.open({
      identity: {
        sessionId,
        workspaceId: 'ws',
        hostId: 'local',
        agent: 'mistral-vibe',
        providerHandle: null
      },
      stateDirectory: directory
    })
    sink.bind({ journal, fence: 1, publish() {} })
    const state = new VibeAppServerState(
      new VibeLiveUsage(directory, fail),
      (method, params) => lane.apply(lane.translator.notification(method, params, 1)),
      fail
    )
    state.session = { id: native }
    const prompt = lane.translator.openPrompt('prompt', 1)
    lane.apply(prompt.events)
    state.pendingPromptId = prompt.promptId
    handleVibeNotification(state, 'turn/started', {
      sessionId: native,
      turn: { id: 'turn', inputEntryId: prompt.promptId, status: 'in_progress' }
    })
    handleVibeNotification(state, 'history/entryAdded', {
      sessionId: native,
      entry: {
        id: 'reply',
        type: 'message',
        role: 'assistant',
        turnId: 'turn',
        generationStatus: 'in_progress',
        content: [{ type: 'text', text: '' }]
      }
    })
    const update = (op: string, path: string, value: string) =>
      handleVibeNotification(state, 'history/entryUpdated', {
        sessionId: native,
        entryId: 'reply',
        patch: [{ op, path, value }]
      })
    const chunk = 'text'.repeat(16)
    for (let index = 0; index < 128; index++) {
      update('append', '/content/0/text', chunk)
      if (index % 16 === 15) {
        await sink.landed()
        lane.retry()
      }
    }
    update('replace', '/generationStatus', 'completed')
    await sink.landed()
    const reply = (await readTestJournalItems(journal)).find((item) => item.body.kind === 'message')
    expect(reply?.revision).toBe(3)
    expect(reply?.body).toMatchObject({
      state: 'completed',
      blocks: [{ type: 'text', text: chunk.repeat(128) }]
    })
  } finally {
    clock.mockRestore()
    lane.dispose()
    sink.close()
    await opener.closeAll()
    await rm(directory, { recursive: true, force: true })
  }
})
