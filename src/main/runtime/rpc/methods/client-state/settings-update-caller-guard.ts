import { InvalidArgumentError, type RpcContext } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS } from '../../../../../shared/settings/host-owned-settings'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import type { z } from 'zod'
import type { SettingsUpdate } from '../../../../../shared/rpc-contract/client-ui/client-settings-params'

export const isPairedDesktopPerson = (ctx: RpcContext): boolean =>
  ctx.callerScope?.kind === 'runtime-paired' &&
  !ctx.callerScope.browser &&
  ctx.caller?.kind === 'paired-device' &&
  isPersonCaller(ctx)

export function assertSettingsUpdateCallerAllowed(
  params: z.output<typeof SettingsUpdate>,
  context: RpcContext
): void {
  const { clientKind, caller, plugin } = context
  // A person at a paired desktop app: never the orca CLI (this host's or a pairing's), a phone or a browser.
  if (
    (PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS.some((key) => params[key] !== undefined) ||
      params.chatNaming !== undefined ||
      params.httpProxyUrl !== undefined ||
      params.httpProxyBypassRules !== undefined) &&
    !isPairedDesktopPerson(context)
  ) {
    throw new InvalidArgumentError('Change this setting from the Orca desktop app.')
  }
  if (
    (params.automaticAccountSwitching !== undefined ||
      params.experimentalAccountSwitching !== undefined ||
      params.pausedAccounts !== undefined) &&
    (clientKind === 'mobile' || plugin || isAgentRpcCaller(caller))
  ) {
    throw new Error('Change automatic account switching from Orca Settings on desktop.')
  }
  // The URL names the server that receives ORCA_GITEA_TOKEN, so only a person may repoint it.
  if (params.giteaApiBaseUrl !== undefined && (plugin || isAgentRpcCaller(caller))) {
    throw new InvalidArgumentError('Change the Gitea server URL from Orca Settings.')
  }
  // Redirecting the workspace root changes where host worktrees live, so only a person may change it.
  if (params.workspaceDir !== undefined && (plugin || isAgentRpcCaller(caller))) {
    throw new InvalidArgumentError('Change the workspace folder from Orca Settings.')
  }
}
