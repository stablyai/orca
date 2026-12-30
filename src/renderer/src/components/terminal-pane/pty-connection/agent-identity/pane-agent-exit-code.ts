import { isSuspendedAgentExitCode } from '#shared/native-chat/agent-presence/native-chat-agent-presence'

/** The 133;D code the next shell-foreground publish carries. A later shell command's code is not the agent's: only a
 *  command the agent ran in, known by its launch, its typed name or a foreground read, may report one. */
export function createPaneAgentExitCode(): {
  commandStarted: (agentExpected: boolean) => void
  /** An agent launch or typed agent command: its own command start, the next one, keeps it the agent's. */
  agentLaunched: () => void
  commandFinished: (exitCode: number | null) => void
  /** Taken once by the publish it rides on; an agent in front marks its command as the agent's. */
  forPublish: (entry: { agent?: unknown; shellForeground?: boolean }) => number | null
} {
  let ranAgent = true
  let launchPending = false
  let finished: number | null = null
  return {
    commandStarted: (agentExpected) => {
      ranAgent = agentExpected || launchPending
      launchPending = false
    },
    agentLaunched: () => {
      ranAgent = true
      launchPending = true
    },
    commandFinished: (exitCode) => {
      // A Ctrl+Z's 148 waits for the read that settles it: a later shell command's code does not replace it.
      if (!isSuspendedAgentExitCode(finished)) {
        finished = ranAgent ? exitCode : null
      }
    },
    forPublish: (entry) => {
      ranAgent ||= entry.agent != null
      // An inconclusive read (neither in front) keeps the code, a Ctrl+Z's 148 too, for the read that settles it.
      if (!entry.shellForeground && entry.agent == null) {
        return null
      }
      const code = entry.shellForeground ? finished : null
      finished = null
      return code
    }
  }
}
