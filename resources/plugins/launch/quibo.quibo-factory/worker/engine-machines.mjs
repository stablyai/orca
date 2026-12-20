import { isEngineError } from './engine.mjs'
import { SAMPLE_MACHINES, SAMPLE_REFUSAL } from './sample-factory.mjs'
import { sampleMode } from './sample-mode.mjs'

// Mirrors the engine's MACHINE_OFFLINE_AFTER_MS: three missed heartbeats.
const OFFLINE_AFTER_MS = 90_000

function machineRow(machine, claims, now) {
  const silent = !machine.lastSeenAt || now - Date.parse(machine.lastSeenAt) > OFFLINE_AFTER_MS
  const blocked = machine.runAgents ? machine.blockedReason : 'Run agents is off'
  const offline = machine.lastSeenAt ? 'No recent heartbeat' : 'Never connected'
  return {
    id: machine.id,
    name: machine.name,
    status: silent ? 'offline' : blocked ? 'not-claiming' : 'online',
    reason: silent ? offline : blocked || null,
    runAgents: machine.runAgents,
    // One live claim per running agent.
    agentCount: claims.filter((claim) => claim.machineId === machine.id).length
  }
}

const describe = (error) => (isEngineError(error) ? error.message : 'The engine is unreachable')

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<typeof import('./engine.mjs').createEngineSource>} engine
 */
export function registerMachines(orca, engine) {
  orca.panels.handle('machines', () =>
    engine.consistent(async () => {
      try {
        if (await sampleMode(orca)) {
          return SAMPLE_MACHINES
        }
        const client = await engine.client()
        if (!client) {
          return { configured: false, person: true, machines: [], error: null }
        }
        const [machines, claims, actor] = await Promise.all([
          client.machines.list(),
          client.claims.list(),
          client.actor()
        ])
        const now = Date.now()
        return {
          configured: true,
          person: actor.kind === 'person',
          machines: machines.map((machine) => ({
            ...machineRow(machine, claims, now),
            self: machine.id === actor.machineId
          })),
          error: null
        }
      } catch (error) {
        return { configured: true, person: true, machines: [], error: describe(error) }
      }
    })
  )

  orca.panels.handle('machine-run-agents', async ({ machineId, runAgents }) => {
    try {
      if (await sampleMode(orca)) {
        return { ok: false, error: SAMPLE_REFUSAL }
      }
      const client = await engine.client()
      if (!client) {
        return { ok: false, error: 'The engine is not configured' }
      }
      await client.machines.setRunAgents(String(machineId), runAgents === true)
      return { ok: true, error: null }
    } catch (error) {
      return { ok: false, error: describe(error) }
    }
  })
}
