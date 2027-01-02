import { TERMINAL_HISTORY_NOT_WRITTEN } from '#shared/workspace/lifecycle/workspace-sleep'

export class FinalCheckpointWaitExpiredError extends Error {
  constructor(sessionId: string) {
    super(`Final history checkpoint did not settle within the teardown deadline: ${sessionId}`)
    this.name = 'FinalCheckpointWaitExpiredError'
  }
}

export class FinalCheckpointNotWrittenError extends Error {
  constructor(sessionId: string) {
    super(
      `Final history checkpoint could not be written (${TERMINAL_HISTORY_NOT_WRITTEN}): ${sessionId}`
    )
    this.name = 'FinalCheckpointNotWrittenError'
  }
}

export class TerminalKilledError extends Error {
  constructor(sessionId: string) {
    super(`Session "${sessionId}" was explicitly killed`)
    this.name = 'TerminalKilledError'
  }
}
