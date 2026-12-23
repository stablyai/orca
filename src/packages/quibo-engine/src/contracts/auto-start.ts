import type { Actor } from './records'

/** Whether agents start on new tickets by themselves, wherever they were created; off until someone turns it on. */
export type AutoStart = { enabled: boolean }

export type AutoStartService = {
  get: (actor: Actor) => Promise<AutoStart>
  set: (actor: Actor, enabled: boolean) => Promise<AutoStart>
}
