import { EngineError, type Ticket, type TicketStatus } from '../contracts'
import { launchNewTicket } from '../client/launch-new-ticket'
import { waitsForLaunch } from '../tickets/waits-for-launch'
import { text, type Command } from './command'
import { connectFromEnvironment } from './engine-connection'
import { describeEvent, followTicket } from './follow'
import { findProject, findTicket } from './lookup'
import { print } from './output'

const STATUSES: Record<TicketStatus, true> = {
  open: true,
  waiting: true,
  'needs-approval': true,
  'needs-owner': true,
  running: true,
  stopping: true,
  done: true,
  cancelled: true
}

function toStatus(value: string): TicketStatus {
  const isStatus = (word: string): word is TicketStatus => Object.hasOwn(STATUSES, word)
  if (!isStatus(value)) {
    throw new EngineError('invalid', `Status is one of ${Object.keys(STATUSES).join(', ')}`)
  }
  return value
}

const line = (ticket: Ticket): void =>
  print(
    `#${ticket.number}`,
    waitsForLaunch(ticket) ? `${ticket.status}, waiting for Launch` : ticket.status,
    `p${ticket.priority}`,
    ...(ticket.internal ? [`internal, for ${ticket.assignedTo ?? 'nobody'}`] : []),
    ticket.title
  )

const howToLaunch = (ticket: Ticket): void => {
  if (waitsForLaunch(ticket)) {
    print(`It waits for Launch. To start it: quibo-engine launch ${ticket.number}`)
  }
}

export const ticketCommands: Command[] = [
  {
    usage: 'list',
    options: { status: { type: 'string' }, project: { type: 'string' } },
    async run(_args, flags) {
      const engine = connectFromEnvironment()
      const project = text(flags, 'project')
      const status = text(flags, 'status')
      const tickets = await engine.call('tickets', 'list', {
        status: status === undefined ? undefined : toStatus(status),
        projectId: project ? (await findProject(engine, project)).id : undefined
      })
      tickets.forEach(line)
    }
  },
  {
    usage: 'show <ticket>',
    async run([ref]) {
      const engine = connectFromEnvironment()
      const ticket = await findTicket(engine, ref)
      line(ticket)
      print('id', ticket.id)
      if (ticket.workflowName) {
        print('workflow', ticket.workflowName)
      }
      const step = ticket.place?.steps[ticket.place.index]
      if (ticket.place && step) {
        print('step', `${step.name} (${ticket.place.index + 1} of ${ticket.place.steps.length})`)
      }
      if (ticket.reason) {
        print('reason', ticket.reason)
      }
      if (ticket.groupId) {
        const { groupId, id } = ticket
        const tickets = await engine.call('tickets', 'list')
        const linked = tickets.filter((other) => other.groupId === groupId && other.id !== id)
        if (linked.length > 0) {
          print('\nLinked tickets')
          linked.forEach(line)
        }
      }
      if (ticket.body) {
        print(`\n${ticket.body}`)
      }
      print('\nComments')
      for (const comment of await engine.call('tickets', 'comments', ticket.id)) {
        print(comment.createdAt, comment.body)
      }
      print('\nHistory')
      for (const event of await engine.call('tickets', 'history', ticket.id)) {
        print(describeEvent(event))
      }
    }
  },
  {
    usage: 'create <title>',
    options: {
      body: { type: 'string' },
      project: { type: 'string' },
      priority: { type: 'string' },
      workflow: { type: 'string' },
      source: { type: 'string' },
      launch: { type: 'boolean' }
    },
    async run([title], flags) {
      const engine = connectFromEnvironment()
      const priority = text(flags, 'priority')
      const project = await findProject(engine, text(flags, 'project'))
      const created = await engine.call('tickets', 'create', {
        title,
        projectId: project.id,
        body: text(flags, 'body'),
        priority: priority === undefined ? undefined : Number(priority),
        workflowName: text(flags, 'workflow'),
        sourceUrl: text(flags, 'source')
      })
      if (!flags.launch) {
        line(created)
        howToLaunch(created)
        return
      }
      const { ticket, notStarted, refused } = await launchNewTicket(
        created,
        () => engine.call('dispatcher', 'launch', created.id),
        () => engine.call('tickets', 'get', created.id)
      )
      line(ticket)
      if (refused) {
        print(`Created, but the launch did not go through. ${refused.code}: ${refused.message}`)
        howToLaunch(ticket)
        return 1
      }
      if (notStarted) {
        print(notStarted)
      }
      if (ticket.reason) {
        print('reason', ticket.reason)
      }
    }
  },
  {
    usage: 'link <ticket> <sibling>',
    async run([ref, sibling]) {
      const engine = connectFromEnvironment()
      const [ticket, other] = await Promise.all([
        findTicket(engine, ref),
        findTicket(engine, sibling)
      ])
      line(await engine.call('tickets', 'link', ticket.id, other.id))
    }
  },
  {
    usage: 'unlink <ticket>',
    async run([ref]) {
      const engine = connectFromEnvironment()
      line(await engine.call('tickets', 'link', (await findTicket(engine, ref)).id, null))
    }
  },
  {
    usage: 'comment <ticket> <text>',
    async run([ref, body]) {
      const engine = connectFromEnvironment()
      await engine.call('tickets', 'comment', (await findTicket(engine, ref)).id, body)
    }
  },
  {
    usage: 'move <ticket> <status>',
    options: { reason: { type: 'string' } },
    async run([ref, status], flags) {
      const engine = connectFromEnvironment()
      const ticket = await findTicket(engine, ref)
      const next = toStatus(status)
      const reason = text(flags, 'reason')
      // Only the engine's own cancel stops the agent that has the ticket.
      const atWork =
        ticket.status === 'running' || (await engine.call('claims', 'get', ticket.id)) !== null
      if (next === 'cancelled' && atWork && ticket.status !== 'done') {
        if (reason) {
          await engine.call('tickets', 'comment', ticket.id, reason)
        }
        await engine.call('recovery', 'cancel', ticket.id)
        line(await engine.call('tickets', 'get', ticket.id))
        return
      }
      line(
        await engine.call('tickets', 'update', ticket.id, ticket.version, { status: next, reason })
      )
    }
  },
  {
    usage: 'launch <ticket>',
    options: {
      reopen: { type: 'boolean' },
      reason: { type: 'string' },
      follow: { type: 'boolean' }
    },
    async run([ref], flags) {
      const reason = text(flags, 'reason')
      if (Boolean(flags.reopen) !== Boolean(reason?.trim())) {
        throw new EngineError('invalid', 'Use --reopen and --reason <text> together')
      }
      const engine = connectFromEnvironment()
      const { id } = await findTicket(engine, ref)
      const notStarted = flags.reopen
        ? await engine.call('dispatcher', 'launch', id, { reopen: true, reason })
        : await engine.call('dispatcher', 'launch', id)
      if (notStarted) {
        print(notStarted)
      }
      if (flags.follow) {
        return followTicket(engine, id)
      }
      const ticket = await engine.call('tickets', 'get', id)
      line(ticket)
      if (ticket.reason) {
        print('reason', ticket.reason)
      }
    }
  },
  {
    usage: 'follow <ticket>',
    async run([ref]) {
      const engine = connectFromEnvironment()
      return followTicket(engine, (await findTicket(engine, ref)).id)
    }
  },
  {
    usage: 'approve <ticket>',
    options: { reject: { type: 'boolean' }, note: { type: 'string' } },
    async run([ref], flags) {
      const engine = connectFromEnvironment()
      if ((await engine.actor()).kind !== 'person') {
        throw new EngineError(
          'forbidden',
          'Approving needs a person: this token belongs to a machine. A computer speaks for a person only while its run agents is off and its token was written again after the last agent run let go'
        )
      }
      const ticket = await findTicket(engine, ref)
      const approvals = await engine.call('approvals', 'list', ticket.id)
      const pending = approvals.find((approval) => approval.decision === 'pending')
      if (!pending) {
        throw new EngineError('not-found', `#${ticket.number} has nothing to approve`)
      }
      const decision = flags.reject ? 'rejected' : 'approved'
      await engine.call('approvals', 'decide', pending.id, decision, text(flags, 'note'))
      print(`#${ticket.number}`, pending.step, decision)
    }
  },
  {
    usage: 'reconcile',
    async run() {
      const findings = await connectFromEnvironment().call('reconciler', 'run')
      for (const finding of findings) {
        print(finding.ticketId, finding.action, finding.kind, finding.detail)
      }
    }
  }
]
