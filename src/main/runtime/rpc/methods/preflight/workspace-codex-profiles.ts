import type { z } from 'zod'
import type { PreflightAgentDetection } from '../../../../../shared/rpc-contract/preflight/preflight-params'
import { getPreflightWslTarget } from '../../../../ipc/preflight/preflight-runtime-target'
import { getSystemCodexHomePath } from '../../../../codex/configuration/homes/codex-home-paths'
import { listCodexProfileNames } from '../../../../codex/configuration/homes/codex-managed-home-profiles'
import type { RpcContext } from '../../core'
import { readOnWorkspaceAgentHost } from './installed-agents'

/** ~/.codex holds the profiles every Codex home Orca launches can read: managed homes link them. */
export function readWorkspaceCodexProfiles(
  params: z.infer<typeof PreflightAgentDetection>,
  ctx: RpcContext
) {
  return readOnWorkspaceAgentHost(
    ctx.runtime,
    params,
    { method: 'preflight.codexProfiles' },
    async (host) =>
      // shortcut: an SSH or WSL Codex reads its own ~/.codex, which this host does not list yet.
      host.kind !== 'local' || getPreflightWslTarget(host.context)
        ? { profiles: [] }
        : { profiles: await listCodexProfileNames(getSystemCodexHomePath()) }
  )
}
