import { BOT_WORK_DEFAULTS_REFUSAL } from '#shared/bots/settings/bot-work-choices'
import { ownersRequestOnly } from '../bots/access/owner-turn'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { assertTeamAllowsBots } from '../../../../bots/access/bot-team-policy'
import type { RuntimeClientSettingsUpdate } from '../../../client/settings/runtime-client-settings-shape'
import {
  isPairedDesktopOnlyAgentLaunchMutationType,
  PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS
} from '../../../../../shared/settings/host-owned-settings'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'

export const isPairedDesktopPerson = (ctx: RpcContext): boolean =>
  ctx.callerScope?.kind === 'runtime-paired' &&
  !ctx.callerScope.browser &&
  ctx.caller?.kind === 'paired-device' &&
  isPersonCaller(ctx)

/**
 * Gates per-project and per-folder `settings.mutateAgentLaunch` mutations to the local desktop
 * window or a person at a paired desktop app, matching `settings.update` desktop-only enforcement.
 */
export function assertAgentLaunchMutationAllowed(
  params: { type: string },
  context: RpcContext
): void {
  if (!isPairedDesktopOnlyAgentLaunchMutationType(params.type)) {
    return
  }
  if (context.plugin) {
    throw new InvalidArgumentError('Change this setting from the Orca desktop app.')
  }
  if (context.caller?.kind === 'desktop' || isPairedDesktopPerson(context)) {
    return
  }
  throw new InvalidArgumentError('Change this setting from the Orca desktop app.')
}

export async function assertSettingsWriteAllowed(
  params: RuntimeClientSettingsUpdate,
  context: RpcContext
) {
  const { clientKind, caller, plugin } = context
  // A person at a paired desktop app: never the orca CLI (this host's or a pairing's), a phone or a browser.
  if (
    (PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS.some((key) => params[key] !== undefined) ||
      params.chatNaming !== undefined) &&
    !isPairedDesktopPerson(context)
  ) {
    throw new InvalidArgumentError('Change this setting from the Orca desktop app.')
  }
  if (
    (params.automaticAccountSwitching !== undefined ||
      params.automaticAccountSwitchingByProvider !== undefined ||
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
  if (params.botWorkIntro !== undefined && isAgentRpcCaller(caller)) {
    throw new InvalidArgumentError('Orca keeps what it told your owner itself.')
  }
  if (params.botCodeWork !== undefined || params.botQuestions !== undefined) {
    await ownersRequestOnly(context, BOT_WORK_DEFAULTS_REFUSAL)
  }
  if (params.botsEnabled !== undefined) {
    assertTeamAllowsBots()
  }
}
