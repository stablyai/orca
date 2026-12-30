import { describe, expect, it } from 'vitest'
import type { ComputerBatchRequest } from '#shared/computer/computer-batch-types'
import { ComputerRunStepsParams } from '#shared/rpc-contract/computer/computer-batch-params'
import { ComputerTreeBaselines } from '../computer-snapshot-tree-diff'
import { cancelComputerBatch, runComputerBatch } from './computer-batch-executor'

const CAPABILITIES = {
  platform: 'darwin',
  provider: 'fake',
  providerVersion: '1',
  protocolVersion: 1,
  supports: {
    actions: { typeTextElement: true },
    batch: { runSteps: true, cancel: true, maxSteps: 16 }
  }
}

function fakeProvider(reply: unknown = { results: [], timings: emptyTimings() }) {
  const sent: unknown[] = []
  return {
    sent,
    capabilities: async () => CAPABILITIES,
    runSteps: async (params: unknown) => {
      sent.push(params)
      return reply
    },
    cancelRun: async () => false
  }
}

function emptyTimings() {
  return { stepMs: [], settleMs: 0, observeMs: 0, totalMs: 0, settled: true }
}

describe('runComputerBatch', () => {
  // Batches run only on macOS, and the blocked combinations differ per platform.
  it.runIf(process.platform === 'darwin')(
    'runs nothing when any step is a blocked key combination',
    async () => {
      const provider = fakeProvider()
      const request: ComputerBatchRequest = ComputerRunStepsParams.parse({
        app: 'Notes',
        steps: [
          { do: 'type', text: 'hello' },
          { do: 'key', combo: 'cmd+q' }
        ]
      })

      await expect(
        runComputerBatch(provider, request, new ComputerTreeBaselines())
      ).rejects.toMatchObject({ code: 'system_shortcut_blocked' })
      expect(provider.sent).toEqual([])
    }
  )

  it('sends steps in the single-action vocabulary, without a screenshot unless asked', async () => {
    const provider = fakeProvider()
    await runComputerBatch(
      provider,
      {
        runId: 'r1',
        session: 's1',
        app: 'Notes',
        windowId: 7,
        steps: [
          { do: 'click', at: { index: 3 }, hold: ['shift'] },
          { do: 'key', combo: 'Return' },
          { do: 'key', combo: 'cmd+s' },
          { do: 'type', app: 'Safari', text: 'x', into: 4 }
        ]
      },
      new ComputerTreeBaselines()
    )

    expect(provider.sent).toEqual([
      {
        runId: 'r1',
        after: { noScreenshot: true },
        steps: [
          {
            method: 'click',
            params: {
              app: 'Notes',
              session: 's1',
              windowId: 7,
              elementIndex: 3,
              modifiers: 'shift'
            }
          },
          {
            method: 'pressKey',
            params: { app: 'Notes', session: 's1', windowId: 7, key: 'Return' }
          },
          { method: 'hotkey', params: { app: 'Notes', session: 's1', windowId: 7, key: 'cmd+s' } },
          {
            method: 'typeText',
            params: { app: 'Safari', session: 's1', text: 'x', elementIndex: 4 }
          }
        ]
      }
    ])
  })

  it('does not start a batch that was stopped before it reached the helper', async () => {
    const provider = fakeProvider()
    await cancelComputerBatch(provider, 'stopped-early')

    const result = await runComputerBatch(
      provider,
      { runId: 'stopped-early', app: 'Notes', steps: [{ do: 'key', combo: 'Return' }] },
      new ComputerTreeBaselines()
    )

    expect(result.interrupted).toBe('user_stop')
    expect(provider.sent).toEqual([])
  })
})
