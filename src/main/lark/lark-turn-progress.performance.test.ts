import { expect, it } from 'vitest'
import {
  buildSettledStatusCard,
  buildStatusCard,
  prepareAnswerDelivery,
  serializedCardByteLength
} from './lark-cards'
import { recordLarkTurnActivity, type LarkTurnActivityState } from './lark-turn-progress'

// Bounds plan reads to 20 entries and keeps status, settled, and answer cards within Lark's 24 KB limit.
it('bounds plan reads and card bytes across 600 activity updates', async () => {
  const state: LarkTurnActivityState = {}
  let titleReads = 0
  const plan = Array.from({ length: 25 }, (_, i) => {
    const title = `Plan step ${i} ${'汉'.repeat(110)}`
    return {
      get title() {
        titleReads += 1
        return title
      },
      status: i === 0 ? ('in_progress' as const) : ('pending' as const)
    }
  })
  for (let i = 0; i < 600; i += 1) {
    recordLarkTurnActivity(state, {
      text: `Running step ${i} ${'*_~`[x](u)<at>'.repeat(10)}`,
      steps: plan
    })
  }
  expect(titleReads).toBeLessThanOrEqual(12_000)
  expect(state.planSteps).toHaveLength(20)

  const statusCard = buildStatusCard({
    statusText: state.currentActivity!,
    steps: state.planSteps,
    canStop: true,
    stopValue: { action: 'stop', externalId: 'cli_1:oc_1' }
  })
  expect(serializedCardByteLength(statusCard)).toBeLessThanOrEqual(24 * 1024)

  const settledCard = buildSettledStatusCard({ kind: 'done', tookMs: 90_000 })
  const delivery = await prepareAnswerDelivery({
    markdown: `a\n${' \n'.repeat(1021)}${'x'.repeat(30_000)}`,
    footerText: 'Scout'
  })
  expect(serializedCardByteLength(settledCard)).toBeLessThanOrEqual(24 * 1024)
  expect(delivery.mode).toBe('file_upload')
  if (delivery.mode === 'file_upload') {
    expect(serializedCardByteLength(delivery.summaryCard)).toBeLessThanOrEqual(24 * 1024)
  }
})
