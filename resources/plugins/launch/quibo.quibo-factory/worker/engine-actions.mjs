import { isEngineError } from './engine.mjs'
import { findEngineTicketId } from './quibo-core.mjs'

const OFFLINE_MS = 90_000
const LAUNCHABLE = new Set(['open', 'waiting', 'needs-owner'])
// The engine's reason is the only thing a client has that says a hold is about the pinned machine.
const PINNED_HOLD = /pinned machine/i

const describe = (error) => (isEngineError(error) ? error.message : 'The engine is unreachable')

function actionsFor(ticket, approvals, machines, person) {
  const pending = approvals.find(
    (approval) => approval.ticketId === ticket.id && approval.decision === 'pending'
  )
  const allowable = person && ticket.status === 'needs-owner' && PINNED_HOLD.test(ticket.reason ?? '')
  return {
    launch: LAUNCHABLE.has(ticket.status),
    approvalId: person ? (pending?.id ?? null) : null,
    approvalBlocked: !person && Boolean(pending),
    allowOnce: allowable
      ? machines
          .filter(
            (machine) =>
              machine.runAgents && Date.now() - Date.parse(machine.lastSeenAt ?? '') < OFFLINE_MS
          )
          .map(({ id, name }) => ({ id, name }))
      : []
  }
}

/**
 * Launch, approve and allow once, all decided by the engine.
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {ReturnType<typeof import('./engine.mjs').createEngineSource>} engine
 */
export function registerEngineActions(orca, engine) {
  // What was loaded stays visible while offline.
  let loaded = {}

  orca.panels.handle('engine-actions', async ({ ticketIds }) => {
    try {
      const client = await engine.client()
      if (!client) {
        return { online: true, tickets: {}, error: null }
      }
      const [tickets, approvals, machines, actor] = await Promise.all([
        client.tickets.list(),
        client.approvals.list(),
        client.machines.list(),
        client.actor()
      ])
      const person = actor.kind === 'person'
      const wanted = new Set(ticketIds)
      loaded = Object.fromEntries(
        tickets
          .filter((ticket) => wanted.has(`T-${ticket.number}`))
          .map((ticket) => [`T-${ticket.number}`, actionsFor(ticket, approvals, machines, person)])
      )
      return { online: true, tickets: loaded, error: null }
    } catch (error) {
      return { online: false, tickets: loaded, error: describe(error) }
    }
  })

  async function act(cardId, run) {
    try {
      const client = await engine.client()
      const ticketId = client ? await findEngineTicketId(client, cardId) : null
      if (!ticketId) {
        return { ok: false, error: 'The engine has no such ticket' }
      }
      await run(client, ticketId)
      return { ok: true, error: null }
    } catch (error) {
      return { ok: false, error: describe(error) }
    }
  }

  orca.panels.handle('engine-launch', ({ ticketId }) =>
    act(ticketId, (client, id) => client.dispatcher.launch(id))
  )
  orca.panels.handle('engine-approve', ({ ticketId, approvalId, approved }) =>
    act(ticketId, (client) =>
      client.approvals.decide(String(approvalId), approved === true ? 'approved' : 'rejected')
    )
  )
  orca.panels.handle('engine-allow-machine', ({ ticketId, machineId }) =>
    act(ticketId, (client, id) => client.approvals.allowMachineOnce(id, String(machineId)))
  )
}
