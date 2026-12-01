import { expect, it } from 'vitest'
import { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'
import { OrcaRuntimeWithAgentPromptRequestCorrelation } from './orca-runtime-agent-prompt-request-correlation'

const PANE = 'repo::tab:leaf'
const HANDLE = 'term-1'
const PTY = 'pty-1'

/** The real recorder and correlation; only the pane, pty and status lookups are stubbed. */
abstract class HookTurnStartRecorder extends OrcaRuntimeWithAgentPromptRequestCorrelation {
  queue(requestId: string): void {
    this.registerAgentPromptRequest(PTY, 1, requestId, 0, null)
  }
  paneRowsChanged(paneKey: string): void {
    this.settlePaneHookTurnStart(paneKey)
  }
}

it("hands a pane's reported turn start to the request queued ahead of it while nobody polls", () => {
  const correlation = new AgentPromptRequestCorrelation()
  let startedAt: number | null = null
  const recorder: HookTurnStartRecorder = Object.assign(
    Object.create(HookTurnStartRecorder.prototype),
    {
      agentPromptCorrelation: correlation,
      subscribeAgentStatusRowChanges: () => () => {},
      getTerminalHandleForPaneKey: (paneKey: string) => (paneKey === PANE ? HANDLE : null),
      getLivePtyForHandle: (handle: string) => (handle === HANDLE ? { pty: { ptyId: PTY } } : null),
      getFreshExplicitAgentStatusForPty: () => ({
        status: startedAt === null ? 'done' : 'working',
        updatedAt: 1,
        stateStartedAt: 1,
        mainAgentWorkingStartedAt: startedAt
      })
    }
  )
  recorder.queue('launch')
  // The launch turn begins and ends after its own observer gave up.
  startedAt = 1_000
  recorder.paneRowsChanged(PANE)
  startedAt = null
  recorder.paneRowsChanged(PANE)
  recorder.queue('brief')
  startedAt = 2_000
  recorder.paneRowsChanged(PANE)
  expect(
    correlation.acceptTurnStart(PTY, 1, 'brief', 0, null, { kind: 'hook', workingStartedAt: 2_000 })
  ).toBe(true)
})
