import { homedir } from 'node:os'
import type { z } from 'zod'
import type { PreflightAgentProfiles } from '../../../../../shared/rpc-contract/preflight/preflight-params'
import { resolveTuiAgentLaunchEnv } from '../../../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { isLegacyAgentSessionAccountHome } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { listAgentProfiles } from '../../../../agent-profiles/list-agent-profiles'
import { getPreflightWslTarget } from '../../../../ipc/preflight/preflight-runtime-target'
import { SshHostNotServedError } from '../../../../providers/ssh-host-not-served-error'
import type { RpcContext } from '../../core'
import { readOnWorkspaceAgentHost } from './installed-agents'

export function readWorkspaceAgentProfiles(
  params: z.infer<typeof PreflightAgentProfiles>,
  ctx: RpcContext
) {
  return readOnWorkspaceAgentHost(
    ctx.runtime,
    params,
    { method: 'preflight.agentProfiles', agent: params.agent },
    async (host) => {
      if (host.kind === 'ssh') {
        throw new SshHostNotServedError(host.connectionId)
      }
      // WSL reads run in the guest; the desktop's env and homes describe Windows instead.
      if (getPreflightWslTarget(host.context)) {
        return { profiles: [] }
      }
      const settings = ctx.runtime.requireStore().getSettings()
      const env = {
        ...process.env,
        ...resolveTuiAgentLaunchEnv(params.agent, settings)
      }
      let codexHome: string | undefined
      if (params.agent === 'codex') {
        try {
          const home = await ctx.runtime.resolveStructuredAgentAccountHome('codex', 'catalog')
          if (isLegacyAgentSessionAccountHome(home)) {
            codexHome = home.path
          }
        } catch {
          // Unavailable account services leave the system Codex home's profiles.
        }
      }
      return {
        profiles: await listAgentProfiles(params.agent, {
          env,
          homeDir: homedir(),
          platform: process.platform,
          codexHome
        })
      }
    }
  )
}
