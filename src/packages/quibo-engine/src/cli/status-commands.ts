import { readEngineBuild } from '../api/engine-build'
import { compareEngineBuild } from '../client/engine-build-drift'
import type { EngineBuild, Ticket, TicketStatus } from '../contracts'
import type { Command } from './command'
import { connectFromEnvironment, type EngineConnection } from './engine-connection'
import { describeEvent } from './follow'
import { print } from './output'

const ORDER: TicketStatus[] = [
  'open',
  'waiting',
  'needs-approval',
  'needs-owner',
  'running',
  'stopping',
  'done',
  'cancelled'
]

type StatusEngine = Pick<EngineConnection, 'call'> & Partial<Pick<EngineConnection, 'build'>>

/** The engine's build, and a warning when it differs from the checkout this CLI was built from. */
export function printEngineBuild(build: EngineBuild | null, own: EngineBuild | undefined): void {
  if (!build) {
    print('Engine', 'build unknown (the engine predates build reporting: update it)')
    return
  }
  print(
    'Engine',
    build.version ?? 'version unknown',
    build.commit?.slice(0, 12) ?? 'commit unknown',
    build.builtAt ? `built ${build.builtAt}` : ''
  )
  const drift = compareEngineBuild(build, { ...own, packaged: false })
  if (drift.kind === 'older' || drift.kind === 'differs') {
    print('  warning', drift.message)
  }
}

async function printRunning(engine: StatusEngine, ticket: Ticket): Promise<void> {
  print(`#${ticket.number}`, `p${ticket.priority}`, ticket.title)
  if (ticket.reason) {
    print('  reason', ticket.reason)
  }
  const history = await engine.call('tickets', 'history', ticket.id)
  const latest = history.reduce<(typeof history)[number] | undefined>(
    (last, event) => (!last || event.sequence > last.sequence ? event : last),
    undefined
  )
  print('  latest', latest ? describeEvent(latest) : 'no events yet')
}

/** Read-only: machines, ticket counts by status, and what is running now. */
export async function printStatus(engine: StatusEngine): Promise<void> {
  const machines = await engine.call('machines', 'list')
  const tickets = await engine.call('tickets', 'list')

  if (engine.build) {
    printEngineBuild(await engine.build(), readEngineBuild())
    print('')
  }
  print('Machines')
  for (const machine of machines) {
    print(
      ' ',
      machine.name,
      machine.kind,
      `run-agents ${machine.runAgents ? 'on' : 'off'}`,
      machine.lastSeenAt ?? 'never seen',
      machine.blockedReason ?? ''
    )
  }

  print('\nTickets')
  for (const status of ORDER) {
    const count = tickets.filter((ticket) => ticket.status === status).length
    print(' ', status.padEnd(15), count)
  }

  const running = tickets.filter((ticket) => ticket.status === 'running')
  print('\nRunning')
  if (running.length === 0) {
    print('  none')
  }
  for (const ticket of running) {
    await printRunning(engine, ticket)
  }
}

export const statusCommands: Command[] = [
  {
    usage: 'status',
    async run() {
      await printStatus(connectFromEnvironment())
    }
  }
]
