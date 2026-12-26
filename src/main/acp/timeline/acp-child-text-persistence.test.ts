import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readTestJournalItems } from '../../native-chat/agent-session-journal/chat-reads/journal-observation.test-support'
import { createTrackedJournalOpener } from '../../native-chat/agent-session-journal/store-lifecycle/journal-host-database-test-support'
import { providerTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import { testEventSinkLogging } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { createDeferredStructuredAgentSessionEventSink } from '../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { OPENCODE_ACP_DIALECT } from '../acp-dialects/opencode-dialect'
import { AcpStructuredLane } from '../journal/acp-structured-lane'

it.each([
  ['opencode', OPENCODE_ACP_DIALECT, { status: 'completed' }],
  ['antigravity', ANTIGRAVITY_ACP_DIALECT, { state: 'completed' }]
] as const)(
  'persists and releases the final text when %s reports child completion',
  async (agent, dialect, completed) => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-child-text-'))
    const opener = createTrackedJournalOpener()
    const logging = testEventSinkLogging()
    const sink = createDeferredStructuredAgentSessionEventSink(logging)
    const lane = new AcpStructuredLane({
      ...logging,
      dialect,
      agent,
      agentName: agent,
      providerSessionId: 'root',
      generation: 'run',
      sink: providerTimelineSink(sink.sink)!,
      onInputAccepted() {},
      onFailed(reason) {
        throw new Error(reason)
      }
    })
    try {
      const journal = await opener.open({
        identity: {
          sessionId: logging.sessionId,
          workspaceId: 'workspace',
          hostId: 'local',
          agent,
          providerHandle: null
        },
        stateDirectory: directory
      })
      sink.bind({ journal, fence: 1, publish() {} })
      const report = (params: Record<string, unknown>) =>
        lane.apply(
          lane.translator.notification(
            `${agent}/session/child_update`,
            { rootSessionId: 'root', childSessionId: 'child', parentSessionId: 'root', ...params },
            1
          )
        )
      const say = (text: string) =>
        report({
          type: 'update',
          update: {
            sessionUpdate: 'agent_message_chunk',
            messageId: 'child-reply',
            content: { type: 'text', text }
          }
        })
      say('base')
      await sink.landed()
      say(' plus tail')
      report({ type: 'status', ...completed })
      // A drain forces text to disk and hides a missed close.
      await sink.landed()
      const messages = (await readTestJournalItems(journal)).filter(
        (item) => item.body.kind === 'message'
      )
      expect(messages).toMatchObject([
        { body: { blocks: [{ type: 'text', text: 'base plus tail' }] } }
      ])
      expect(sink.liveText({ appends: true, shown: true })).toEqual([])
    } finally {
      lane.dispose()
      sink.close()
      await opener.closeAll()
      await rm(directory, { recursive: true, force: true })
    }
  }
)
