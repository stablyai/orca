import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { claudeProviderHandle } from '../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { AgentSessionSubscribeEvent } from '../../../../../../shared/agent-session/agent-session-wire'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalRenderItem
} from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { AgentSessionSubscribers } from '../structured-agent-session-subscribers'
import type { LiveTextReaders } from '../../../journal-ingress/structured-agent-session-event-sink'
import {
  fixture,
  journals,
  SESSION
} from './structured-agent-session-subscriber-contract.test-fixture'

const replyText = (event: AgentSessionSubscribeEvent | undefined): string | undefined => {
  const body = event?.type === 'batch' ? event.batch.items[0]?.body : undefined
  return body?.kind === 'message' && body.blocks[0]?.type === 'text'
    ? body.blocks[0].text
    : undefined
}

/** `reply` is a Claude or Codex reply's newest text, read only for shown viewers; `timeline` is a
 *  provider timeline's, which every reader took before viewers said they were shown. */
async function chat(source: 'reply' | 'timeline' = 'reply') {
  const journal = await journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'claude',
      providerHandle: claudeProviderHandle('provider-1', null)
    },
    stateDirectory: join(fixture.root, SESSION)
  })
  let text = 'The reply so far'
  const read = (readers?: LiveTextReaders): readonly AgentJournalRenderItem[] =>
    source === 'reply' && readers?.shown === false
      ? []
      : [
          {
            itemId: 'reply',
            revision: 1,
            sequence: journal.cursor().sequence,
            observedAt: 1,
            body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
          }
        ]
  const subscribers = new AgentSessionSubscribers({
    readLiveText: (_sessionId, readers) => read(readers),
    readSessionJournal: () => journal
  })
  let setShown = (_shown: boolean): void => {}
  const open = async (viewer?: { shown: boolean }) => {
    const events: AgentSessionSubscribeEvent[] = []
    subscribers.open({
      id: viewer ? 'viewer' : 'older',
      sessionId: SESSION,
      journal,
      fence: 1,
      emit: (event) => events.push(event),
      ...(viewer
        ? {
            liveTextViewer: 'connection:chat',
            liveTextShown: viewer.shown,
            onLiveTextShown: (set: (shown: boolean) => void) => {
              setShown = set
            }
          }
        : {})
    })
    await vi.waitFor(() => expect(events.length).toBeGreaterThan(0))
    return events
  }
  const publish = async (next: string) => {
    text = next
    subscribers.publishLiveText(SESSION, journal, 1, read)
    await new Promise<void>((resolve) => setImmediate(resolve))
  }
  // A save the viewer has not caught up to yet, so it is behind until the next publication.
  const commitUnpublished = (clientMessageId: string) =>
    journal.appendItem(
      { provider: 'orca', clientMessageId },
      { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'An earlier note' }] },
      { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  return {
    open,
    publish,
    commitUnpublished,
    publishSaves: () => subscribers.publish(SESSION, journal),
    setText: (next: string) => (text = next),
    setShown: (shown: boolean) => setShown(shown)
  }
}

it("sends an older reader no reply's live text, only the saves it got before", async () => {
  const { open, publish } = await chat()
  const events = await open()
  const opened = events.length
  await publish('The reply so far, and more')
  expect(events).toHaveLength(opened)
})

it("still sends an older reader a provider timeline's live text", async () => {
  const { open, publish } = await chat('timeline')
  const events = await open()
  const opened = events.length
  await publish('The timeline so far, and more')
  await vi.waitFor(() => expect(events.length).toBe(opened + 1))
  expect(replyText(events.at(-1))).toBe('The timeline so far, and more')
})

it('sends a hidden viewer no live text, then its newest text once it says it is shown', async () => {
  const { open, publish, setText, setShown } = await chat()
  const events = await open({ shown: false })
  const opened = events.length
  await publish('The reply so far, and more')
  expect(events).toHaveLength(opened)
  // The newest text arrives with no publication at all while hidden.
  setText('The reply so far, and more that arrived while it was hidden')
  setShown(true)
  await vi.waitFor(() => expect(events.length).toBe(opened + 1))
  expect(replyText(events.at(-1))).toBe(
    'The reply so far, and more that arrived while it was hidden'
  )

  setShown(false)
  await publish('The reply so far, and more that arrived while it was hidden, and after')
  expect(events).toHaveLength(opened + 1)
})

it('sends a viewer shown while behind its newest text after it catches up', async () => {
  const { open, setText, setShown, commitUnpublished, publishSaves } = await chat()
  const events = await open({ shown: false })
  await commitUnpublished('note-1')
  // A paused thought: its newest text grows no more, so no later window would carry it.
  setText('The thought so far, paused')
  setShown(true)
  await new Promise<void>((resolve) => setImmediate(resolve))
  expect(events.some((event) => replyText(event) === 'The thought so far, paused')).toBe(false)

  publishSaves()
  await vi.waitFor(() => expect(replyText(events.at(-1))).toBe('The thought so far, paused'))
})
