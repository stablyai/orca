import { join } from 'node:path'
import { expect, it } from 'vitest'
import { codexProviderHandle } from '../../../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionSubscribeEvent } from '../../../../../../shared/agent-session/agent-session-wire'
import type { StructuredAgentSessionObservedWork } from '../../../observations/structured-agent-session-observed-work'
import { ForkMarkerSubscriptions } from '../agent-session-fork-marker-delivery'
import {
  deliverToSubscriber,
  type SubscriberDeliveryPort
} from '../agent-session-subscriber-catch-up'
import type { Subscriber } from '../agent-session-subscribe-input'
import {
  fixture,
  journals,
  SESSION
} from './structured-agent-session-subscriber-contract.test-fixture'

it('carries live goal continuation through a catch-up batch', async () => {
  const journal = await journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'codex',
      providerHandle: codexProviderHandle('thread-1')
    },
    stateDirectory: join(fixture.root, SESSION)
  })
  await journal.appendItem(
    { provider: 'codex', threadId: 'thread-1', turnId: 'turn-1', ordinal: 0 },
    { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'working' }] },
    { fence: 1, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
  )

  const events: AgentSessionSubscribeEvent[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test double for the published work fields read during catch-up.
  const work = {
    publishedLatestTurn: (latest: unknown) => latest,
    actionablePromptIds: () => [],
    working: () => false,
    goalContinues: () => true,
    workViewKey: () => 'goal-work',
    publishedSubmission: (submission: unknown) => submission,
    restatedSubmissions: () => [],
    requestProjection: () => ({})
  } as unknown as StructuredAgentSessionObservedWork
  const port: SubscriberDeliveryPort = {
    hooks: {
      readWorkFrame: async (_sessionId, _journal, read) => {
        const result = await read(undefined)
        return { work, value: result.value, current: () => true }
      }
    },
    emit: async (_subscriber, event) => {
      events.push(event)
    },
    isActive: () => true,
    activity: () => null
  }
  const subscriber: Subscriber = {
    id: 'sub',
    sessionId: SESSION,
    cursor: { epoch: journal.cursor().epoch, sequence: 0 },
    fence: 1,
    boundedFrames: false,
    workView: 'goal-work',
    emit: (event) => {
      events.push(event)
    }
  }

  await deliverToSubscriber(port, {
    subscriber,
    journal,
    hostNow: 1_000,
    emitCheckpoint: false
  })

  expect(events.find((event) => event.type === 'batch')).toMatchObject({
    type: 'batch',
    goalContinues: true
  })
})

it('restates goal continuation when a fork marker refresh emits a row batch', async () => {
  const journal = await journals.open({
    identity: {
      sessionId: SESSION,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'codex',
      providerHandle: codexProviderHandle('thread-1')
    },
    stateDirectory: join(fixture.root, `${SESSION}-fork`)
  })
  const marker = {
    forkedFrom: {
      sessionId: 'source',
      itemId: 'source-item',
      childBoundary: { kind: 'start' as const }
    },
    sourceName: 'Source',
    sourceForked: false,
    sourceMissing: false
  }
  const events: AgentSessionSubscribeEvent[] = []
  const port: SubscriberDeliveryPort = {
    hooks: {},
    emit: async (_subscriber, event) => {
      events.push(event)
    },
    isActive: () => true,
    activity: () => null
  }
  const subscriber: Subscriber = {
    id: 'fork-sub',
    sessionId: SESSION,
    cursor: { epoch: journal.cursor().epoch, sequence: 0 },
    fence: 1,
    boundedFrames: false,
    hostWork: { goalContinues: true },
    readForkMarker: () => marker,
    emit: () => {}
  }
  const subscriptions = new ForkMarkerSubscriptions(
    () => port,
    () => [],
    () => 1_000,
    () => journal,
    () => {}
  )

  await subscriptions.refresh(subscriber, journal)

  expect(events.find((event) => event.type === 'batch')).toMatchObject({
    type: 'batch',
    goalContinues: true
  })
})
