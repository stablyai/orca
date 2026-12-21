import { admitResumeSpawn } from '../../../../ipc/pty/host-env/saved-resume-admission'
import { assertTerminalStartAllowed } from '../../../terminal/launch/terminal-start-ownership'
import { notShared, defineMethod } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import {
  AgentTeamsPrepareLaunch,
  AgentTeamsTmuxCompat
} from '../../../../../shared/rpc-contract/terminal/terminal-unary-params'

export const TERMINAL_AGENT_TEAMS_METHODS = [
  defineLayoutWriteMethod({
    name: 'agentTeams.tmuxCompat',
    ...notShared('workspace'),
    params: AgentTeamsTmuxCompat,
    handler: async (params, { runtime, signal }) => ({
      tmux: await runtime.handleAgentTeamsTmuxCompat(params, signal)
    })
  }),
  defineMethod({
    name: 'agentTeams.prepareLaunch',
    ...notShared('workspace'),
    params: AgentTeamsPrepareLaunch,
    handler: async ({ paneKey, env, argv, prepareAuth }, { runtime }) => {
      // A launcher typed directly into a shell never passes through terminal.send.
      if (argv?.length) {
        const token = env?.ORCA_AGENT_LAUNCH_TOKEN
        const handle = token && runtime.getTerminalHandleForPaneKey(paneKey)
        const ptyId = handle && runtime.resolveLiveLeafForHandle(handle)?.ptyId
        const launch = ptyId ? runtime.getTerminalLaunchResult(ptyId) : undefined
        const saved =
          token && token === launch?.launchToken ? launch.savedResumeDecision : undefined
        // The shell can outlive its original admission. Check the same saved session again.
        const restore =
          saved?.verdict === 'admitted' && saved.agent === 'claude'
            ? ({
                launchAgent: saved.agent,
                resumeProviderSession: saved.providerSession,
                resumeOrigin: 'saved'
              } as const)
            : undefined
        const admission = restore && (await admitResumeSpawn(runtime, restore, null))
        await assertTerminalStartAllowed(
          runtime,
          ['claude', ...argv],
          admission?.verdict === 'admitted' ? restore : undefined
        )
      }
      return {
        launch: await runtime.prepareClaudeAgentTeamsLeader({ paneKey, baseEnv: env, prepareAuth })
      }
    }
  })
]
