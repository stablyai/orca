import { describe, expect, it } from 'vitest'
import { registerCompose } from '../../resources/plugins/launch/quibo.quibo-factory/worker/compose.mjs'
import { registerBudgets } from '../../resources/plugins/launch/quibo.quibo-factory/worker/engine-budgets.mjs'
import { registerMachines } from '../../resources/plugins/launch/quibo.quibo-factory/worker/engine-machines.mjs'
import { registerMembers } from '../../resources/plugins/launch/quibo.quibo-factory/worker/engine-members.mjs'
import { registerWorkflows } from '../../resources/plugins/launch/quibo.quibo-factory/worker/engine-workflows.mjs'
import { registerSampleMode } from '../../resources/plugins/launch/quibo.quibo-factory/worker/sample-mode.mjs'

describe('quibo-factory sample mode', () => {
  it('refuses to send before the MCP hub is read, also right after being turned off', async () => {
    const handlers = {}
    const read = []
    const settings = { sampleData: true, hubFolder: '/nonexistent-hub' }
    const orca = {
      panels: { handle: (name, handler) => (handlers[name] = handler) },
      settings: {
        get: async (key) => (read.push(key), settings[key]),
        set: async (key, value) => void (settings[key] = value)
      }
    }
    registerCompose(orca)
    registerSampleMode(orca)

    const refused = 'Sample data: nothing is sent. Turn it off and refresh the Inbox.'
    expect(await handlers.send({ to: 'architect', text: 'hi' })).toEqual({ error: refused })
    expect(await handlers.reply({ id: 7, text: 'hi' })).toEqual({ error: refused })
    expect(read).not.toContain('hubFolder')

    await handlers['sample-data']({ on: false })
    expect(await handlers.reply({ id: -1, text: 'hi' })).toEqual({
      error: 'This is a sample message. Refresh the Inbox.'
    })
    expect(read).not.toContain('hubFolder')
  })

  it('never reaches the engine from the organisation panels', async () => {
    const handlers = {}
    const orca = {
      panels: { handle: (name, handler) => (handlers[name] = handler) },
      settings: { get: async () => true }
    }
    const engine = {
      consistent: (read) => read(),
      client: () => {
        throw new Error('the engine was reached')
      }
    }
    registerWorkflows(orca, engine)
    registerMembers(orca, engine)
    registerBudgets(orca, engine)
    registerMachines(orca, engine)

    const refused = 'Sample data is read only. Turn it off to make changes.'
    for (const save of ['workflowSave', 'memberSave', 'budgetSave']) {
      expect(await handlers[save]({ organisation: 'sample.example' })).toEqual({ error: refused })
    }
    expect(await handlers['machine-run-agents']({ machineId: 'x', runAgents: true })).toEqual({
      ok: false,
      error: refused
    })
    for (const read of ['workflows', 'members', 'budgets', 'machines']) {
      expect(await handlers[read]()).toMatchObject({ sample: true, error: null })
    }
  })
})
