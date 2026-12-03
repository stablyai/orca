import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { RuntimeClient } from '../../../../cli/runtime/client'
import { followPipelineEvents } from '../../../../cli/pipelines/pipeline-event-follow'
import {
  PIPELINE_EVENT_STREAM_METHODS as methods,
  PipelineEventSnapshot,
  PipelineEventStreamFrame,
  type PipelineEventCliFrame
} from '../../../../shared/pipelines/v2/pipeline-event-stream-contract'
import { pipelineV2TemplateFixture } from '../../../../shared/pipelines/v2/pipeline-v2.test-fixture'
import { PipelineStore } from '../../pipelines/pipeline-store'
import {
  pipelineV2AdmissionFixture,
  settleV2Stage,
  v2Mutation
} from '../../pipelines/v2/pipeline-v2.test-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'
import { PIPELINE_EVENT_METHODS } from '../methods/pipelines/pipeline-event-stream-methods'
import { STATUS_METHODS } from '../methods/host-management/status'
import { OrcaRuntimeRpcServer } from './runtime-rpc'

it('replays a slow consumer’s unapplied cursor and finds the final durable fact without a wake', async () => {
  const userDataPath = mkdtempSync(join(tmpdir(), 'orca-pipe-feed-'))
  const store = new PipelineStore(join(userDataPath, 'runs.sqlite'))
  const runtime = new OrcaRuntimeService()
  const template = pipelineV2TemplateFixture()
  template.stages = [template.stages[0]]
  template.stages[0].outcomes[0].target = { kind: 'finish' }
  const admission = pipelineV2AdmissionFixture(template)
  store.createV2(admission)
  Object.defineProperty(runtime, 'pipelineRuntime', {
    value: { store, assertWorkspace: async () => {} }
  })
  const server = new OrcaRuntimeRpcServer({
    runtime,
    userDataPath,
    enableWebSocket: true,
    wsPort: 0,
    methods: [...STATUS_METHODS, ...PIPELINE_EVENT_METHODS]
  })
  const controller = new AbortController()
  try {
    await server.start()
    const client = new RuntimeClient(userDataPath, 3000, null, null)
    const selector = { id: 'run-1', projectId: 'project-1', expectedInstanceId: 'instance-1' }
    expect((await client.call(methods.describe)).result).toMatchObject({
      capability: 'pipeline-events@1'
    })
    const snapshot = PipelineEventSnapshot.parse(
      (await client.call(methods.snapshot, selector)).result
    )
    const cursor = snapshot.watermark
    expect(cursor.sequence).toBe(1)

    const slowFrames: PipelineEventStreamFrame[] = []
    const slow = client.followPipelineEvents(
      { ...selector, cursor },
      {
        signal: controller.signal,
        onFrame: (value) => {
          const frame = PipelineEventStreamFrame.parse(value)
          slowFrames.push(frame)
          if (frame.type === 'heartbeat') {
            v2Mutation(store, { kind: 'pause', reason: 'private operator note' })
          } else if (frame.type === 'events_lost') {
            controller.abort()
          }
        }
      }
    )
    await slow.catch((error: unknown) => {
      if (!controller.signal.aborted) {
        throw error
      }
    })
    expect(slowFrames.map((frame) => frame.type)).toEqual([
      'subscribed',
      'heartbeat',
      'event',
      'events_lost'
    ])
    expect(slowFrames.at(-1)).toMatchObject({
      type: 'events_lost',
      reason: 'slow_consumer',
      recovery: 'replay',
      deliveredCursor: { sequence: 2 }
    })

    v2Mutation(store, { kind: 'resume' })
    const offer = server.createPairingOffer({
      address: '127.0.0.1',
      scope: 'runtime',
      name: 'Pipeline observer'
    })
    if (!offer.available) {
      throw new Error('WebSocket pairing unavailable')
    }
    const paired = new RuntimeClient(userDataPath, 3000, offer.pairingUrl, null)
    const discovery = await paired.call(methods.describe)
    const frames: PipelineEventCliFrame[] = []
    const result = await followPipelineEvents(
      paired,
      {
        ...selector,
        cursor,
        expectedRuntimeId: discovery._meta.runtimeId
      },
      async (frame) => {
        frames.push(frame)
        if (frame.type === 'ack' && frame.appliedCursor.sequence === 3) {
          settleV2Stage(store)
        }
      },
      true
    )
    expect(result).toBe(0)
    const facts = frames.filter((frame) => frame.type === 'event' || frame.type === 'terminal')
    expect(facts.map((frame) => [frame.cursor.sequence, frame.change])).toEqual([
      [2, 'pause'],
      [3, 'resume'],
      [4, 'reserve'],
      [5, 'bind'],
      [6, 'submit'],
      [7, 'settle']
    ])
    expect(facts[0]).toEqual(slowFrames[2])
    expect(facts.at(-1)).toMatchObject({
      type: 'terminal',
      run: { state: 'completed', revision: 6, invocationId: 'invocation-1' }
    })
    expect(JSON.stringify(facts)).not.toContain('private operator note')
    expect((await client.call(methods.snapshot, selector)).result).toMatchObject({
      watermark: { scope: cursor.scope, sequence: 7 },
      run: { state: 'completed', revision: 6 }
    })
    expect(
      (
        await client.call(methods.page, {
          ...selector,
          cursor: { ...cursor, scope: { ...cursor.scope, hostId: 'different' } }
        })
      ).result
    ).toMatchObject({
      type: 'error',
      code: 'pipeline_cursor_scope_mismatch'
    })
  } finally {
    controller.abort()
    await server.stop()
    store.close()
    rmSync(userDataPath, { recursive: true, force: true })
  }
})
