import type { ExactTerminalStop } from './exact-terminal-stop'
import type { TerminalStopsDeps } from './terminal-stops-contract'
import { WORKTREE_TERMINAL_SLEEP_TIMEOUT_MS } from './worktree-terminal-sleep'

/** Puts one resumable agent's terminal to sleep beside other live ones. */
export class AgentTerminalSleep {
  constructor(
    private readonly deps: Pick<TerminalStopsDeps, 'catalog' | 'ptyHost' | 'resume'>,
    private readonly exactTerminalStop: ExactTerminalStop,
    private readonly markPaneSleeping: (ptyId: string) => void
  ) {}

  /** False until the terminal's stop is verified. */
  async sleep(
    worktreeSelector: string,
    ptyId: string,
    stillEligible: () => boolean
  ): Promise<boolean> {
    const { catalog, ptyHost, resume } = this.deps
    if (!resume.sleepResumeRecords.mayResume(ptyId)) {
      return false
    }
    const { id } = await catalog.resolveWorkspaceSelector(worktreeSelector)
    const release = await ptyHost.terminalLeases.acquire(
      id,
      'exclusive',
      Date.now() + WORKTREE_TERMINAL_SLEEP_TIMEOUT_MS
    )
    try {
      resume.assertAgentSleepAdmitted(ptyId)
      // Why before the stop: a PTY's exit clears its hook rows, and with them the session ids.
      const resumeCapture = await resume.sleepResumeRecords.capture(id, new Set([ptyId]))
      if (!resumeCapture.get(ptyId)?.records.length) {
        return false
      }
      const stop = await this.exactTerminalStop.stop(worktreeSelector, [ptyId], {
        keepHistory: true,
        targetOnly: true,
        confirmStop: () => {
          if (!stillEligible()) {
            return false
          }
          resume.sleptAgents.noteWorkspaceSleepStops([ptyId])
          return true
        },
        onLateSleep: () => void resume.sleepResumeRecords.persist(id, resumeCapture, [ptyId])
      })
      if (stop.remainingLivePtyIds?.includes(ptyId)) {
        return false
      }
      this.markPaneSleeping(ptyId)
      await resume.sleepResumeRecords.persist(id, resumeCapture, [ptyId])
      return stop.postStopVerified
    } finally {
      release()
    }
  }
}
