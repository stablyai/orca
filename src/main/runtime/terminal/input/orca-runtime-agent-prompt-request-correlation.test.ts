import { expect, it } from 'vitest'
import { AgentPromptRequestCorrelation } from './agent-prompt-request-correlation'
import { OrcaRuntimeWithAgentPromptRequestCorrelation } from './orca-runtime-agent-prompt-request-correlation'
import type { AgentPromptTurnStartEvidence } from './agent-prompt-submission-verification'

const PANE = 'repo::tab:leaf'
const HANDLE = 'term-1'
const PTY = 'pty-1'

/** The real subscription and correlation; only the pane, pty and status lookups are stubbed. */
abstract class HookTurnStartRecorder extends OrcaRuntimeWithAgentPromptRequestCorrelation {
  queue(requestId: string): void {
    this.registerAgentPromptRequest(PTY, 1, requestId, 0, null)
  }
  accept(requestId: string, evidence: AgentPromptTurnStartEvidence): boolean {
    return this.acceptAgentPromptTurnStart(PTY, 1, requestId, 0, null, evidence)
  }
  forget(requestId: string): void {
    this.forgetAgentPromptRequest(PTY, 1, requestId)
  }
}

function paneWithRows() {
  const correlation = new AgentPromptRequestCorrelation()
  const status: { startedAt: number | null } = { startedAt: null }
  let rowsChanged: (paneKey: string) => void = () => {}
  const recorder: HookTurnStartRecorder = Object.assign(
    Object.create(HookTurnStartRecorder.prototype),
    {
      agentPromptCorrelation: correlation,
      subscribeAgentStatusRowChanges: (listener: (paneKey: string) => void) => {
        rowsChanged = listener
        return () => {}
      },
      getTerminalHandleForPaneKey: (paneKey: string) => (paneKey === PANE ? HANDLE : null),
      getLivePtyForHandle: (handle: string) => (handle === HANDLE ? { pty: { ptyId: PTY } } : null),
      agentPromptLifecycleByPtyId: new Map(),
      getPtyLifecycleGeneration: () => 1,
      getFreshExplicitAgentStatusForPty: () => ({
        status: status.startedAt === null ? 'done' : 'working',
        updatedAt: 1,
        stateStartedAt: 1,
        mainAgentWorkingStartedAt: status.startedAt
      })
    }
  )
  return { correlation, recorder, status, rowsChanged: () => rowsChanged(PANE) }
}

it("hands a pane's reported turn start to the request queued ahead of it while nobody polls", () => {
  const { correlation, recorder, status, rowsChanged } = paneWithRows()
  recorder.queue('launch')
  // The launch turn begins and ends after its own observer gave up.
  status.startedAt = 1_000
  rowsChanged()
  status.startedAt = null
  rowsChanged()
  recorder.queue('brief')
  status.startedAt = 2_000
  rowsChanged()
  expect(
    correlation.acceptTurnStart(PTY, 1, 'brief', 0, null, { kind: 'hook', workingStartedAt: 2_000 })
  ).toBe(true)
})

it("keeps reading a pane's rows for the start a settled turn still owes", () => {
  const { recorder, status, rowsChanged } = paneWithRows()
  recorder.queue('a')
  // a's turn opens a working edge; its own observer confirms it before its hook row lands.
  expect(
    recorder.accept('a', { kind: 'lifecycle', workingSequence: 1, hookWorkingStartedAt: null })
  ).toBe(true)
  recorder.forget('a')
  status.startedAt = 1_000
  rowsChanged()
  recorder.queue('b')
  status.startedAt = 2_000
  rowsChanged()
  expect(recorder.accept('b', { kind: 'hook', workingStartedAt: 2_000 })).toBe(true)
})
