/** The 133;D code the next shell-foreground publish carries. A later shell command's code is not the agent's: only a
 *  command the agent ran in, known by its launch, its typed name or a foreground read, may report one. */
export function createPaneAgentExitCode(): {
  commandStarted: (agentExpected: boolean) => void
  commandFinished: (exitCode: number | null) => void
  /** Taken once by the publish it rides on; an agent in front marks its command as the agent's. */
  forPublish: (entry: { agent?: unknown; shellForeground?: boolean }) => number | null
} {
  let ranAgent = true
  let finished: number | null = null
  return {
    commandStarted: (agentExpected) => {
      ranAgent = agentExpected
    },
    commandFinished: (exitCode) => {
      finished = ranAgent ? exitCode : null
    },
    forPublish: (entry) => {
      ranAgent ||= entry.agent != null
      const code = entry.shellForeground ? finished : null
      finished = null
      return code
    }
  }
}
