import type { HarnessSubagentResult } from '../../shared/harness/harness-subagent-contract'
import type {
  HarnessChatCompletion,
  HarnessDecisionAnswer,
  HarnessRun,
  HarnessRunStartRequest,
  HarnessRunSummary
} from '../../shared/harness/harness-run-types'

type HarnessCaller = { sessionId: string | null; worktreeId: string | null }

/** What RPC methods, hooks and launches need from the run service, without importing the engine. */
export type HarnessChatRuns = {
  list: () => Promise<HarnessRunSummary[]>
  get: (runId: string) => Promise<HarnessRun | null>
  /** Every kept run in full, newest first. */
  listRuns: () => Promise<HarnessRun[]>
  stop: (runId: string) => void
  start: (request: HarnessRunStartRequest) => Promise<HarnessRun>
  findChatRun: (
    caller: HarnessCaller,
    options?: { resumeInterrupted?: boolean }
  ) => Promise<HarnessRun | null>
  bindChatSession: (runId: string, sessionId: string) => void
  completeChat: (runId: string, completion: HarnessChatCompletion) => boolean
  completeSubagent: (runId: string, prompt: string, output: string) => HarnessSubagentResult
  waitForChange: (runId: string, timeoutMs: number) => Promise<HarnessRun | null>
  answer: (runId: string, answer: HarnessDecisionAnswer) => void
  editsAllowed: (caller: HarnessCaller) => boolean
  chatInstructions: (worktreeId: string, sessionId: string) => string | null
}

let service: HarnessChatRuns | null = null

/** RPC methods run outside the IPC registration that owns the service; they reach it here. */
export function setHarnessRunService(next: HarnessChatRuns): void {
  service = next
}

export function getHarnessRunService(): HarnessChatRuns | null {
  return service
}
