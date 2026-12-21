import { describe, expect, it } from 'vitest'
import {
  describeConnection,
  readConnectedMachine
} from '../../resources/plugins/launch/quibo.quibo-factory/worker/engine-connection-details.mjs'

const machines = [
  { id: 'm-1', name: 'Mac mini', runAgents: true },
  { id: 'm-2', name: 'Studio', runAgents: false }
]

function clientWith(actor) {
  return {
    machines: { list: async () => machines },
    actor: async () => actor
  }
}

describe('engine connection details', () => {
  it('reads this machine and its run agents flag from the engine', async () => {
    const machine = await readConnectedMachine(clientWith({ kind: 'machine', machineId: 'm-2' }))
    expect(machine).toEqual({ name: 'Studio', runAgents: false })
  })

  it('reports no machine when the signed-in actor is not a listed machine', async () => {
    const machine = await readConnectedMachine(clientWith({ kind: 'person' }))
    expect(machine).toBeNull()
  })

  it('names the engine URL, the machine and run agents ON or OFF', () => {
    expect(
      describeConnection({
        url: 'http://127.0.0.1:7741',
        machine: { name: 'Studio', runAgents: false }
      })
    ).toBe('Engine http://127.0.0.1:7741 · Machine Studio · Run agents OFF')
  })

  it('says run agents is unknown until the machine is read', () => {
    expect(describeConnection({ url: 'http://127.0.0.1:7741', machine: null })).toBe(
      'Engine http://127.0.0.1:7741 · Machine unknown · Run agents unknown'
    )
  })
})
