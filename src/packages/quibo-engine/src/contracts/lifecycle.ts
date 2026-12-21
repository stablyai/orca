import type { EngineError } from './errors'
import type { Actor, Id, Ticket } from './records'

/** `reopen` first moves a done, cancelled or needs-owner ticket to open, and needs a `reason`. */
export type LaunchOptions = { reopen?: boolean; reason?: string }

export type Dispatcher = {
  start: () => Promise<void>
  /** Claims nothing further; running work finishes. */
  stop: () => Promise<void>
  /** Whether this engine still has a run open for the ticket. */
  isRunning: (ticketId: Id) => boolean
  /** Follows again an agent that outlived the run which started it, under its lapsed claim. */
  adopt: (ticket: Ticket) => Promise<void>
  /**
   * "Launch": run this ticket now, waiting a while for an earlier claim to be let go.
   * Returns why nothing new started, or null.
   */
  launch: (actor: Actor, ticketId: Id, options?: LaunchOptions) => Promise<string | null>
  /** Local changes and launches the central database has not received yet. */
  waitingToSync: (actor: Actor) => Promise<number>
}

export type Recovery = {
  /** After a restart: check sessions and requeue expired leases. */
  reconcile: () => Promise<void>
  /** Stops the agent before the ticket leaves "stopping". */
  cancel: (actor: Actor, ticketId: Id) => Promise<void>
  remove: (actor: Actor, ticketId: Id) => Promise<void>
}

export type ApiServer = {
  /** With a refusal, every admitted request is answered with it instead. */
  listen: (refusal?: EngineError) => Promise<{ url: string }>
  close: () => Promise<void>
}

export type ServiceStatus = { installed: boolean; running: boolean; detail: string }

export type ServiceManager = {
  install: () => Promise<void>
  uninstall: () => Promise<void>
  status: () => Promise<ServiceStatus>
}
