import { describe, expect, it } from 'vitest'
import { parseRecordedWorkerLaunchOptions } from './worker-launch-preferences'

describe('parseRecordedWorkerLaunchOptions', () => {
  it('falls back to the effective model and effort when requested is null', () => {
    const raw = JSON.stringify({
      launch: {
        requested: { agent: null, model: null, effort: null },
        effective: { agent: 'claude', model: 'opus', effort: 'high' }
      }
    })

    expect(parseRecordedWorkerLaunchOptions(raw)).toMatchObject({
      model: 'opus',
      effort: 'high'
    })
  })

  it('keeps the requested model and effort over the effective selection', () => {
    const raw = JSON.stringify({
      launch: {
        requested: { agent: 'claude', model: 'sonnet', effort: 'low' },
        effective: { agent: 'claude', model: 'opus', effort: 'high' }
      }
    })

    expect(parseRecordedWorkerLaunchOptions(raw)).toMatchObject({
      model: 'sonnet',
      effort: 'low'
    })
  })
})
