import type { TerminalCreateOptions } from './terminal-create-options'
import type { terminalCreateTeamAllocation } from './terminal-create-team-allocation'

type Allocation = ReturnType<typeof terminalCreateTeamAllocation>

export function prepareTerminalAgentTeamStartup(
  allocation: Allocation,
  launch: TerminalCreateOptions,
  baseEnv: Record<string, string>,
  handle: string,
  mode: Parameters<Allocation['prepare']>[0]['claudeAgentTeamsMode'],
  release: () => void
) {
  return allocation
    .prepare(
      {
        launchConfig: launch.launchConfig,
        command: launch.command,
        claudeAgentTeamsSourceCommand: launch.claudeAgentTeamsSourceCommand,
        claudeAgentTeamsMode: mode,
        baseEnv: { ...process.env, ...baseEnv },
        adoptedBeforeLaunch: null
      },
      handle
    )
    .catch((error: unknown) => {
      release()
      throw error
    })
}
