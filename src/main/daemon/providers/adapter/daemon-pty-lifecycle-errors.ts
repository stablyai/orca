export class FinalCheckpointWaitExpiredError extends Error {
  constructor(sessionId: string) {
    super(`Final history checkpoint did not settle within the teardown deadline: ${sessionId}`)
    this.name = 'FinalCheckpointWaitExpiredError'
  }
}

export class FinalCheckpointNotWrittenError extends Error {
  constructor(sessionId: string) {
    super(
      `Final history checkpoint could not be written (terminal_history_not_written): ${sessionId}`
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
