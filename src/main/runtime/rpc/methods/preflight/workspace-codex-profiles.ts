import type { z } from 'zod'
import type { PreflightAgentDetection } from '../../../../../shared/rpc-contract/preflight/preflight-params'
import { getPreflightWslTarget } from '../../../../ipc/preflight/preflight-runtime-target'
import { requireLegacyAgentSessionAccountHome } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { listCodexProfileNames } from '../../../../codex/configuration/homes/codex-managed-home-profiles'
import type { RpcContext } from '../../core'
import { readOnWorkspaceAgentHost } from './installed-agents'

export function readWorkspaceCodexProfiles(
  params: z.infer<typeof PreflightAgentDetection>,
  ctx: RpcContext
) {
  return readOnWorkspaceAgentHost(
    ctx.runtime,
    params,
    { method: 'preflight.codexProfiles' },
    async (host) => {
      if (host.kind !== 'local' || getPreflightWslTarget(host.context)) {
        return { profiles: [] }
      }
      const account = await ctx.runtime.resolveStructuredAgentAccountHome('codex', 'catalog')
      return {
        profiles: await listCodexProfileNames(requireLegacyAgentSessionAccountHome(account).path)
      }
    }
  )
}
