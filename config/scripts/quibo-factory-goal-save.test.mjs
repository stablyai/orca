import { describe, expect, it } from 'vitest'
import { registerGoals } from '../../resources/plugins/launch/quibo.quibo-factory/worker/engine-goals.mjs'

function setup() {
  const handlers = {}
  const calls = []
  const record = (name) => async (value) => calls.push([name, value])
  const orca = {
    settings: {
      get: async (key) => (key === 'engineUrl' ? 'http://engine.test:4000' : undefined)
    },
    panels: { handle: (name, handler) => (handlers[name] = handler) }
  }
  const client = { goals: { create: record('create'), measure: record('measure') } }
  registerGoals(orca, { client: async () => client })
  return { save: handlers.goalSave, calls }
}

describe('goal save', () => {
  it('never turns a blank number into zero and reads a bare date as the whole day', async () => {
    const { save, calls } = setup()
    const base = { organisation: 'engine.test:4000', action: 'create', title: 'T', metric: 'M' }
    await save({ ...base, target: '5', budget: ' ', deadline: '2027-01-31' })
    expect(calls[0][1]).toEqual({
      title: 'T',
      metric: 'M',
      target: 5,
      budget: Number.NaN,
      deadline: '2027-01-31T23:59:59Z'
    })
  })

  it('writes nothing when the panel was showing another organisation', async () => {
    const { save, calls } = setup()
    const result = await save({
      organisation: 'other.test',
      action: 'measure',
      goalId: 'g',
      current: '1'
    })
    expect(result.error).toBeTruthy()
    expect(calls).toEqual([])
  })
})
