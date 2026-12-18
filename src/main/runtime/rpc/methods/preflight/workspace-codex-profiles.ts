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
      const store = ctx.runtime.requireStore()
      const accountId = normalizeCodexRuntimeSelection(store.getSettings()).host
      let accountChanged = false
      const stopWatching = store.onSettingsChanged?.((_updates, settings) => {
        accountChanged ||= accountId !== normalizeCodexRuntimeSelection(settings).host
      })
      try {
        const account = await ctx.runtime.resolveStructuredAgentAccountHome('codex', 'catalog')
        const home = requireLegacyAgentSessionAccountHome(account).path
        const profiles = await listCodexProfileNames(home)
        if (
          accountChanged ||
          accountId !== normalizeCodexRuntimeSelection(store.getSettings()).host
        ) {
          throw new Error('The active Codex account changed while loading its profiles.')
        }
        return { profiles, profileHomeBinding: codexProfileHomeBinding(home, accountId) }
      } finally {
        stopWatching?.()
      }
    }
  )
}
