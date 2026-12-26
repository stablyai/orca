import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { TerminalCreateOptions } from './terminal-create-options'
import { terminalCreatePinnedClaudeAccountId } from './terminal-create-claude-account-field'
import type { ClaudeAgentTeamsService } from '../agent-teams/claude-agent-teams-service'
import type { PtySpawnOutcome } from '../../../ipc/pty/spawn/spawn-outcome'
import { buildRuntimeAgentTeamsLaunchPlan } from './agent-teams-launch-plan'

/** Only the exact allocation belongs to this start until the process accepts it. */
export function terminalCreateTeamAllocation(teams: ClaudeAgentTeamsService) {
  let teamId: string | undefined
  const release = () => {
    if (teamId) {
      teams.releaseTeam(teamId)
      teamId = undefined
    }
  }
  return {
    release,
    prepare: (
      {
        scope,
        ...args
      }: Omit<
        Parameters<typeof buildRuntimeAgentTeamsLaunchPlan>[0],
        'createTeamEnv' | 'claudeAgentTeamsMode' | 'pinnedClaudeAccountId' | 'launch'
      > & {
        launch: TerminalCreateOptions
        scope: {
          store: RuntimeStore | null
          worktreeId: string
          workspace: { connectionId?: string | null }
        }
      },
      leaderHandle: string
    ) => {
      release()
      return buildRuntimeAgentTeamsLaunchPlan({
        ...args,
        claudeAgentTeamsMode: scope.store?.getSettings?.().claudeAgentTeamsMode,
        pinnedClaudeAccountId: terminalCreatePinnedClaudeAccountId(scope.store, args.launch, {
          worktreeId: scope.worktreeId,
          connectionId: scope.workspace.connectionId
        }),
        createTeamEnv: (shimDir, shimBin) => {
          const allocation = teams.createLaunchEnv({
            leaderHandle,
            baseEnv: { ...process.env, ...args.launchEnv },
            shimDir,
            shimBin
          })
          teamId = allocation.teamId
          return allocation.env
        }
      })
    },
    acceptOutcome: (outcome: PtySpawnOutcome) => {
      if (outcome.kind === 'committed' && !outcome.result.isReattach) {
        teamId = undefined
      }
    },
    acceptFresh: (
      result: Pick<PtySpawnOutcome['result'], 'agentSessionEnsure' | 'stablePaneOwner'>
    ) => {
      if (result.agentSessionEnsure?.disposition !== 'adopted' && !result.stablePaneOwner) {
        teamId = undefined
      }
    }
  }
}
