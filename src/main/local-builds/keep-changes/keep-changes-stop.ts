import type { KeepChangesProblem } from '#shared/updater/keep-changes-update'

/** Ends a run with something the user can act on. Nothing they own has changed at this point. */
export class KeepChangesStop extends Error {
  constructor(
    readonly problem: KeepChangesProblem,
    readonly details?: string[],
    readonly logPath?: string
  ) {
    super(problem)
    this.name = 'KeepChangesStop'
  }
}
