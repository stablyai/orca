import { expect, it } from 'vitest'
import {
  buildSettledStatusCard,
  buildStatusCard,
  prepareAnswerDelivery,
  serializedCardByteLength
} from './lark-cards'
import {
  buildLarkTurnSteps,
  countLarkTurnSteps,
  recordLarkTurnActivity,
  type LarkTurnActivityState
} from './lark-turn-progress'

// #71620 keeps only the first 20 plan entries and the newest 20 activities on long turns.
it('bounds plan reads, retained history and card bytes across 600 activity updates', () => {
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
  expect(state.activityPhases).toHaveLength(20)
  expect(state.planSteps).toHaveLength(20)
  expect(state.seenActivityHashes?.size).toBe(600)

  const liveSteps = buildLarkTurnSteps(state, { done: false })
  const totalSteps = countLarkTurnSteps(state, liveSteps)
  expect(totalSteps).toBe(620)

  const statusCard = buildStatusCard({
    statusText: state.currentActivity!,
    steps: liveSteps,
    totalSteps,
    canStop: true,
    stopValue: { action: 'stop', externalId: 'cli_1:oc_1' }
  })
  expect(serializedCardByteLength(statusCard)).toBeLessThanOrEqual(24 * 1024)

  const settledCard = buildSettledStatusCard({
    kind: 'done',
    steps: buildLarkTurnSteps(state, { done: true }),
    totalSteps,
    tookMs: 90_000
  })
  const delivery = prepareAnswerDelivery({
    markdown: `a\n${' \n'.repeat(1021)}${'x'.repeat(30_000)}`,
    footerText: 'Scout'
  })
  expect(serializedCardByteLength(settledCard)).toBeLessThanOrEqual(24 * 1024)
  expect(delivery.mode).toBe('file_upload')
  if (delivery.mode === 'file_upload') {
    expect(serializedCardByteLength(delivery.summaryCard)).toBeLessThanOrEqual(24 * 1024)
  }
})
