import { isEngineError } from './engine.mjs'
import { findEngineTicketId, isSyncConflict } from './quibo-core.mjs'

const OFFLINE_MS = 90_000
const LAUNCHABLE = new Set(['open', 'waiting', 'needs-owner'])
// The engine's reason is the only thing a client has that says a hold is about the pinned machine.
const PINNED_HOLD = /pinned machine/i
// Settling a conflict either keeps the finished result or queues the ticket to run again.
const RESOLUTIONS = new Set(['done', 'open'])

class EngineInputError extends Error {}

const describe = (error) =>
  isEngineError(error) || error instanceof EngineInputError
    ? error.message
    : 'The engine is unreachable'

function actionsFor(ticket, approvals, machines, person) {
  const pending = approvals.find(
    (approval) => approval.ticketId === ticket.id && approval.decision === 'pending'
  )
  const allowable = person && ticket.status === 'needs-owner' && PINNED_HOLD.test(ticket.reason ?? '')
  const conflict = isSyncConflict(ticket)
  return {
    // Launching would leave the conflict's reason on a running ticket.
    launch: LAUNCHABLE.has(ticket.status) && !conflict,
    conflict,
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
  let loaded = { organisation: '', tickets: {} }

  orca.panels.handle('engine-actions', ({ ticketIds }) =>
    engine.consistent(async () => {
      const organisation = await engine.organisation()
      try {
        const client = await engine.client()
        if (!client) {
          return { organisation, online: true, tickets: {}, error: null }
        }
        const [tickets, approvals, machines, actor] = await Promise.all([
          client.tickets.list(),
          client.approvals.list(),
          client.machines.list(),
          client.actor()
        ])
        const person = actor.kind === 'person'
        const wanted = new Set(ticketIds)
        const entries = tickets
          .filter((ticket) => wanted.has(`T-${ticket.number}`))
          .map((ticket) => [`T-${ticket.number}`, actionsFor(ticket, approvals, machines, person)])
        loaded = { organisation, tickets: Object.fromEntries(entries) }
        return { organisation, online: true, tickets: loaded.tickets, error: null }
      } catch (error) {
        const kept = loaded.organisation === organisation ? loaded.tickets : {}
        return { organisation, online: false, tickets: kept, error: describe(error) }
      }
    })
  )

  async function act({ ticketId: cardId, organisation }, run) {
    try {
      const client = await engine.client()
      if ((await engine.organisation()) !== organisation) {
        return { ok: false, error: 'The organisation changed. Refresh and try again.' }
      }
      const ticketId = client ? await findEngineTicketId(client, cardId) : null
      if (!ticketId) {
        return { ok: false, error: 'The engine has no such ticket' }
      }
      // A launch that starts nothing says why, as the CLI shows it.
      const notStarted = await run(client, ticketId)
      return typeof notStarted === 'string'
        ? { ok: false, error: notStarted }
        : { ok: true, error: null }
    } catch (error) {
      return { ok: false, error: describe(error) }
    }
  }

  orca.panels.handle('engine-launch', (input) =>
    act(input, (client, id) => client.dispatcher.launch(id))
  )
  orca.panels.handle('engine-approve', (input) =>
    act(input, (client) =>
      client.approvals.decide(
        String(input.approvalId),
        input.approved === true ? 'approved' : 'rejected',
        // An older engine takes no note at all.
        ...(input.approved !== true && input.note ? [String(input.note)] : [])
      )
    )
  )
  orca.panels.handle('engine-resolve-conflict', (input) =>
    act(input, async (client, id) => {
      const status = String(input.status)
      if (!RESOLUTIONS.has(status)) {
        throw new EngineInputError('Choose done or open')
      }
      const ticket = await client.tickets.get(id)
      if (!isSyncConflict(ticket)) {
        throw new EngineInputError('This ticket no longer has a sync conflict')
      }
      // The version makes the engine refuse if the ticket moved since it was read.
      await client.tickets.update(id, ticket.version, { status, reason: null })
    })
  )
  orca.panels.handle('engine-allow-machine', (input) =>
    act(input, (client, id) => client.approvals.allowMachineOnce(id, String(input.machineId)))
  )
}
