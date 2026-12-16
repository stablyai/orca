import type { z } from 'zod'
import type { PreflightAgentDetection } from '../../../../../shared/rpc-contract/preflight/preflight-params'
import { getPreflightWslTarget } from '../../../../ipc/preflight/preflight-runtime-target'
import { requireLegacyAgentSessionAccountHome } from '../../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { listCodexProfileNames } from '../../../../codex/configuration/homes/codex-managed-home-profiles'
import { normalizeCodexRuntimeSelection } from '../../../../codex-accounts/account-management/runtime-selection'
import { codexProfileHomeBinding } from '../../../../codex/configuration/homes/codex-profile-home-binding'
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
      const selectedAccountId = () =>
        normalizeCodexRuntimeSelection(ctx.runtime.requireStore().getSettings()).host
      const accountId = selectedAccountId()
      const account = await ctx.runtime.resolveStructuredAgentAccountHome('codex', 'catalog')
      const home = requireLegacyAgentSessionAccountHome(account).path
      const profiles = await listCodexProfileNames(home)
      if (accountId !== selectedAccountId()) {
        throw new Error('The active Codex account changed while loading its profiles.')
      }
      return { profiles, profileHomeBinding: codexProfileHomeBinding(home, accountId) }
    }
  )
}
