import {
  notImplemented,
  type EngineContext,
  type EventStore,
  type MemberService,
  type TicketService
} from '../contracts'

export function createEventStore(_context: EngineContext): EventStore {
  return notImplemented<EventStore>('tickets.events')
}

export function createTicketService(_context: EngineContext): TicketService {
  return notImplemented<TicketService>('tickets')
}

export function createMemberService(_context: EngineContext): MemberService {
  return notImplemented<MemberService>('tickets.members')
}
