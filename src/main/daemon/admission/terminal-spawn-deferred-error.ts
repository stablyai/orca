import { TERMINAL_SPAWN_DEFERRED_PREFIX } from '../../../shared/terminal/pty/admission/spawn-admission-contract'

export class TerminalSpawnDeferredError extends Error {
  constructor(
    readonly reason: string,
    options?: ErrorOptions
  ) {
    super(`${TERMINAL_SPAWN_DEFERRED_PREFIX}${reason}`, options)
    this.name = 'TerminalSpawnDeferredError'
  }
}
