import {
  EngineError,
  type Id,
  type Machine,
  type Member,
  type Project,
  type Ticket
} from '../contracts'
import type { EngineConnection } from './engine-connection'

/** Accepts the short number people see, or the id. */
export async function findTicket(engine: EngineConnection, ref: string): Promise<Ticket> {
  // Negative numbers are the temporary ones unsynced tickets show.
  const number = /^#?(-?\d+)$/.exec(ref)?.[1]
  const tickets = await engine.call('tickets', 'list')
  const found = tickets.find((ticket) =>
    number ? ticket.number === Number(number) : ticket.id === ref
  )
  if (!found) {
    throw new EngineError('not-found', `No ticket ${ref}`)
  }
  return found
}

function findNamed<T extends { id: Id; name: string }>(kind: string, all: T[], ref: string): T {
  const byId = all.find((item) => item.id === ref)
  const matches = byId ? [byId] : all.filter((item) => item.name === ref)
  if (matches.length !== 1) {
    throw matches.length
      ? new EngineError('invalid', `Several ${kind}s are named ${ref}: use the id`)
      : new EngineError('not-found', `No ${kind} ${ref}`)
  }
  return matches[0]
}

export async function findMachine(engine: EngineConnection, ref: string): Promise<Machine> {
  return findNamed('machine', await engine.call('machines', 'list'), ref)
}

export async function findMember(engine: EngineConnection, ref: string): Promise<Member> {
  return findNamed('member', await engine.call('members', 'list'), ref)
}

/** Without a name, the only project there is. */
export async function findProject(engine: EngineConnection, ref?: string): Promise<Project> {
  const projects = await engine.call('members', 'projects')
  if (ref) {
    return findNamed('project', projects, ref)
  }
  if (projects.length !== 1) {
    throw new EngineError(
      'invalid',
      projects.length ? 'Name one with --project' : 'Add a project first: project add <name>'
    )
  }
  return projects[0]
}
