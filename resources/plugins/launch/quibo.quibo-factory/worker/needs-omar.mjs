import { SAMPLE_GOALS } from './engine-goals.mjs'
import { isEngineError } from './engine.mjs'
import { factoryHost } from './factory-host.mjs'
import { createPhaseMapper } from './phase-columns.mjs'
import { PgReaderError } from './quibo-core.mjs'
import {
  buildWorkerList,
  createFixtureHost,
  HostError
} from './quibo-herdr.mjs'
import { MissingDsnError, openReader } from './reader.mjs'
import { sampleMode } from './sample-mode.mjs'
import { createStatusRules, isRecord, text, toTicketCard } from './ticket-card.mjs'
import { humanNames, isFor, isUnread } from './unread.mjs'

const MAX_ITEMS = 50
const PRIORITY = ['escalation', 'approval', 'merge', 'spec', 'blocked', 'goal']


// The engine's gates are its ticket statuses; its phase for them does not say what is needed.
function ticketWait(card, target, gates) {
  if (target === 'review' && card.pr && !gates.includes('needs-owner')) {
    return { reason: 'merge', detail: `${card.pr.label} is waiting for you to review and merge` }
  }
  if (gates.includes('needs-approval')) {
    return { reason: 'approval', detail: 'A step is waiting for your approval' }
  }
  if (gates.includes('needs-owner')) {
    return { reason: 'blocked', detail: 'The ticket stopped and needs you' }
  }
  const spec = target === 'spec' || gates.some((gate) => /spec/i.test(gate))
  return {
    reason: spec ? 'spec' : 'blocked',
    detail: `Ticket waiting on you${card.phase ? ` in ${card.phase}` : ''}`
  }
}

// The engine decides what is off track; this only words it.
function goalItem(goal) {
  return {
    key: `goal:${goal.id}`,
    reason: 'goal',
    title: goal.title,
    detail: `${goal.metric}: ${goal.current} of ${goal.target} · $${goal.spent.toFixed(2)} of $${goal.budget.toFixed(2)} spent · due ${goal.deadline.slice(0, 10)}`,
    ticket: ''
  }
}

/** Everything waiting on the human, most pressing first. */
export function buildQueue({ tickets, messages, agents, goals, names, rules, column }) {
  const items = goals.filter((goal) => goal.offTrack).map(goalItem)
  for (const row of messages) {
    if (row.urgent === true && isUnread(row) && isFor(row, names)) {
      const ticket = row.ticket ?? ''
      items.push({
        key: `message:${row.id}`,
        reason: 'escalation',
        title: `${ticket ? `${ticket} · ` : ''}from ${row.sender ?? ''}`,
        detail: String(row.text ?? '').slice(0, 200),
        ticket
      })
    }
  }
  for (const row of tickets) {
    const card = toTicketCard(row, rules)
    const target = column(card.phase)
    if (!card.needsHuman || target === 'done') {
      continue
    }
    const body = isRecord(row.body) ? row.body : {}
    const gates = Array.isArray(body.humanGates) ? body.humanGates : []
    const waiting = ticketWait(card, target, gates.map(text))
    items.push({
      key: `ticket:${card.id}`,
      reason: waiting.reason,
      title: `${card.id} · ${card.title}`,
      detail: waiting.detail,
      ticket: card.id
    })
  }
  for (const agent of agents) {
    items.push({
      key: `agent:${agent.paneId}`,
      reason: 'blocked',
      title: agent.name,
      detail: 'Agent is blocked and waiting for input',
      ticket: agent.ticketId ?? ''
    })
  }
  return items.sort((a, b) => PRIORITY.indexOf(a.reason) - PRIORITY.indexOf(b.reason))
}

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {typeof openReader} openTickets
 * @param {Pick<ReturnType<typeof import('./engine.mjs').createEngineSource>, 'client' | 'organisation'>} [engine]
 */
function createQueueReader(orca, openTickets, engine) {
  async function setting(key) {
    return String((await orca.settings.get(key)) ?? '').trim()
  }

  async function blockedAgents(sample) {
    try {
      const adapter = sample ? createFixtureHost() : await factoryHost(orca)
      const list = buildWorkerList(await adapter.agents())
      return { agents: list.groups.waiting, warning: null }
    } catch (error) {
      const cause = error instanceof HostError ? error.message : 'Cannot read agents'
      return { agents: [], warning: `Blocked agents are not listed. ${cause}` }
    }
  }

  async function readGoals(sample) {
    try {
      const client = sample ? null : await engine?.client()
      const goals = sample ? SAMPLE_GOALS : ((await client?.goals.list()) ?? [])
      return { goals, warning: null }
    } catch (error) {
      const cause = isEngineError(error) ? error.message : 'The engine is unreachable'
      return { goals: [], warning: `Off-track goals are not listed. ${cause}` }
    }
  }

  const currentOrganisation = async (sample) =>
    sample ? '' : ((await engine?.organisation()) ?? '')

  return async function read(sample) {
    const organisation = await currentOrganisation(sample)
    const { agents, warning } = await blockedAgents(sample)
    const { goals, warning: goalWarning } = await readGoals(sample)
    const names = await humanNames(orca)
    const rules = createStatusRules({
      waiters: (await setting('needsHumanWaiters')) || 'human',
      canaryPattern: ''
    })
    const column = createPhaseMapper(await setting('phaseColumns'))
    let tickets = []
    let messages = []
    // The Inbox below reports a database failure; agents stay listed without it.
    let failed = null
    try {
      const reader = await openTickets(await setting('envFile'), sample)
      try {
        ;[tickets, messages] = await Promise.all([
          reader.tickets(500),
          // The engine has no factory mail.
          reader.messages?.({ limit: 100 }) ?? []
        ])
      } finally {
        await reader.close()
      }
    } catch (error) {
      // Other errors may quote the connection string.
      const safe =
        error instanceof PgReaderError || error instanceof MissingDsnError || isEngineError(error)
      failed = `Tickets and escalations are not listed. ${safe ? error.message : 'Cannot connect to the database.'}`
    }
    // A switch mid-read would file one org's cards under the other.
    if ((await currentOrganisation(sample)) !== organisation) {
      return read(sample)
    }
    return {
      organisation,
      items: buildQueue({ tickets, messages, agents, goals, names, rules, column }),
      warnings: [failed, goalWarning, warning].filter(Boolean),
      failed: {
        factory: failed !== null,
        agents: warning !== null,
        goals: goalWarning !== null
      }
    }
  }
}

/**
 * @param {import('orca/worker').OrcaWorker} orca
 * @param {typeof openReader} [openTickets] The engine's ticket source, when there is one.
 * @param {Parameters<typeof createQueueReader>[2]} [engine] Where goals are read from.
 */
export function registerNeedsOmar(orca, openTickets = openReader, engine) {
  const readQueue = createQueueReader(orca, openTickets, engine)
  let loaded = { organisation: '', tickets: [] }
  orca.panels.handle('needs-omar', async () => {
    const { organisation, items, warnings, failed } = await readQueue(await sampleMode(orca))
    if (!failed.factory) {
      loaded = { organisation, tickets: items.filter((item) => item.key.startsWith('ticket:')) }
    }
    // Tickets already loaded stay listed, so they can be read while offline.
    const kept = loaded.organisation === organisation ? loaded.tickets : []
    const shown = failed.factory ? [...kept, ...items] : items
    return { items: shown.slice(0, MAX_ITEMS), total: shown.length, warnings }
  })
  return readQueue
}
