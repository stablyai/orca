import type { RuntimeTerminalAgentStatusEvent } from './terminal-agent-status-events'
import type { TerminalAgentStatusTarget } from './terminal-pane-attribution'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { TerminalSideEffectFact } from '../../../../shared/terminal/output/terminal-side-effect-facts'
import type {
  RuntimePtyTitleTrackerEntry,
  RuntimePtyWorktreeRecord
} from '../records/runtime-terminal-state-records'
import { createCommandCodeOutputStatusDetector } from '../../../../shared/agent-status/output/command-code-output-status'

type DoneCandidate = {
  prompt: string
  dueAt: number
  timer: ReturnType<typeof setTimeout> | null
}

export type CommandCodeCompletionHost = {
  getPty(ptyId: string): RuntimePtyWorktreeRecord | undefined
  targetsOf(ptyId: string): TerminalAgentStatusTarget[]
  isStoppedReversibly(ptyId: string): boolean
  readStatusRow(paneKey: string): AgentStatusIpcPayload | undefined
  publishStatus(event: RuntimeTerminalAgentStatusEvent): void
  recordFact(ptyId: string, fact: TerminalSideEffectFact): void
}

/** Command Code's working and done rows, read from its output. */
export class CommandCodeCompletion {
  private readonly doneCandidates = new Map<string, DoneCandidate>()

  constructor(private readonly host: CommandCodeCompletionHost) {}

  /** An in-place stop holds a due Done back; it lands only if that stop fails. */
  onStopSettled(ptyId: string, stopped: boolean): void {
    const candidate = this.doneCandidates.get(ptyId)
    if (!candidate) {
      return
    }
    if (stopped) {
      this.cancel(ptyId)
    } else if (candidate.timer === null) {
      this.arm(ptyId, candidate)
    }
  }

  cancel(ptyId: string): void {
    const candidate = this.doneCandidates.get(ptyId)
    if (candidate?.timer) {
      clearTimeout(candidate.timer)
    }
    this.doneCandidates.delete(ptyId)
  }

  private arm(ptyId: string, candidate: DoneCandidate): void {
    candidate.timer = setTimeout(
      () => {
        candidate.timer = null
        if (this.doneCandidates.get(ptyId) !== candidate) {
          return
        }
        const pty = this.host.getPty(ptyId)
        if (this.host.isStoppedReversibly(ptyId)) {
          return
        }
        this.doneCandidates.delete(ptyId)
        if (!pty?.connected) {
          return
        }
        for (const target of this.host.targetsOf(ptyId)) {
          const row = this.host.readStatusRow(target.paneKey)
          if (
            row?.agentType !== 'command-code' ||
            row.state !== 'working' ||
            (row.prompt.trim() && row.prompt.trim() !== candidate.prompt)
          ) {
            continue
          }
          this.host.publishStatus({
            ptyId,
            ...target,
            origin: 'process',
            payload: {
              state: 'done',
              prompt: row.prompt.trim() || candidate.prompt,
              agentType: 'command-code'
            }
          })
        }
      },
      Math.max(0, candidate.dueAt - Date.now())
    )
    candidate.timer.unref?.()
  }

  createDetector(
    ptyId: string,
    startupCommand: string | null
  ): NonNullable<RuntimePtyTitleTrackerEntry['commandCodeDetector']> {
    return createCommandCodeOutputStatusDetector({
      startupCommand,
      onWorking: (prompt) => {
        this.cancel(ptyId)
        for (const target of this.host.targetsOf(ptyId)) {
          const row = this.host.readStatusRow(target.paneKey)
          const foreground = this.host.getPty(ptyId)?.foregroundAgent
          if (
            foreground
              ? foreground !== 'command-code'
              : row?.agentType && row.agentType !== 'unknown' && row.agentType !== 'command-code'
          ) {
            continue
          }
          const normalized = prompt.trim()
          if (
            row?.agentType === 'command-code' &&
            row.state === 'done' &&
            (!normalized || normalized === row.prompt.trim())
          ) {
            continue
          }
          this.host.publishStatus({
            ptyId,
            ...target,
            origin: 'process',
            payload: {
              state: 'working',
              prompt: normalized || (row?.state === 'working' ? row.prompt : ''),
              agentType: 'command-code'
            }
          })
        }
        this.host.recordFact(ptyId, { kind: 'command-code-working', prompt })
      },
      onDone: (prompt) => {
        this.cancel(ptyId)
        if (prompt.trim()) {
          const candidate: DoneCandidate = {
            prompt: prompt.trim(),
            dueAt: Date.now() + 1500,
            timer: null
          }
          this.doneCandidates.set(ptyId, candidate)
          this.arm(ptyId, candidate)
        }
        this.host.recordFact(ptyId, { kind: 'command-code-done', prompt })
      }
    })
  }
}
