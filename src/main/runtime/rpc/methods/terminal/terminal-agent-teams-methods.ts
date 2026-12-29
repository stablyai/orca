import { normalizeAgentProviderSession } from '#shared/agent-session/lifecycle/agent-session-resume'
import { parseResumeInvocations } from '../../../../ai-vault/structured-sessions/resume-invocations'
import { admitResumeSpawn } from '../../../../pty/host-env/saved-resume-admission'
import { assertTerminalStartAllowed } from '../../../terminal/launch/terminal-start-ownership'
import { notShared, defineMethod } from '../../core'
import { defineLayoutWriteMethod } from '../../layout-write-method'
import {
  AgentTeamsPrepareLaunch,
  AgentTeamsTmuxCompat
} from '#shared/rpc-contract/terminal/terminal-unary-params'
import type { RpcResultByMethod } from '#shared/rpc-contract/rpc-result-by-method'

export const TERMINAL_AGENT_TEAMS_METHODS = [
  defineLayoutWriteMethod({
    name: 'agentTeams.tmuxCompat',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AgentTeamsTmuxCompat,
    handler: async (
      params,
      { runtime, signal }
    ): Promise<RpcResultByMethod['agentTeams.tmuxCompat']> => ({
      tmux: await runtime.parts.crew.claudeTeamLeads.handleTmuxCompat(params, signal)
    })
  }),
  defineMethod({
    name: 'agentTeams.prepareLaunch',
    ...notShared('workspace'),
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: AgentTeamsPrepareLaunch,
    handler: async (
      { paneKey, env, argv, cwd, prepareAuth },
      { runtime, caller }
    ): Promise<RpcResultByMethod['agentTeams.prepareLaunch']> => {
      // A launcher typed directly into a shell never passes through terminal.send.
      const admit = async (ptyId: string) => {
        const token = env?.ORCA_AGENT_LAUNCH_TOKEN
        const launch = runtime.parts.launches.getTerminalLaunchResult(ptyId)
        const saved =
          token && token === launch?.launchToken ? launch.savedResumeDecision : undefined
        // The shell can outlive its original admission. Check the same saved session again.
        const session =
          saved?.verdict === 'admitted' && saved.agent === 'claude'
            ? normalizeAgentProviderSession(launch?.resumeProviderSession ?? saved.providerSession)
            : null
        const command = ['claude', ...(argv ?? [])]
        const matches =
          session &&
          parseResumeInvocations(command).some(
            ({ target }) =>
              target &&
              (target.toLowerCase() === session.id.toLowerCase() ||
                target === session.transcriptPath)
          )
        const restore = matches
          ? ({
              launchAgent: 'claude',
              resumeProviderSession: session,
              resumeOrigin: 'saved'
            } as const)
          : undefined
        const admission = restore && (await admitResumeSpawn(runtime, restore, null))
        if (admission && admission.verdict !== 'admitted') {
          throw new Error(
            admission.verdict === 'unverifiable'
              ? 'agent_session_ownership_unknown'
              : 'agent_session_conflict'
          )
        }
        // Local CLI spawns `claude` directly in its own process.cwd(); non-local callers fail closed.
        const trustedCwd = caller?.kind === 'local-cli' ? cwd : undefined
        await assertTerminalStartAllowed(
          runtime.parts.chatHost,
          command,
          admission ? restore : undefined,
          () => runtime.parts.resume.resolveTerminalResumeScopeByPtyId(ptyId, trustedCwd)
        )
      }
      return {
        launch: await runtime.parts.crew.claudeTeamLeads.prepareLeader({
          paneKey,
          baseEnv: env,
          prepareAuth,
          admit: argv?.length ? admit : undefined
        })
      }
    }
  })
]
