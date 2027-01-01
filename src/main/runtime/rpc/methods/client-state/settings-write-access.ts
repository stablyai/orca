import { BOT_WORK_DEFAULTS_REFUSAL } from '#shared/bots/settings/bot-work-choices'
import { ownersRequestOnly } from '../bots/access/owner-turn'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'
import { assertTeamAllowsBots } from '../../../../bots/access/bot-team-policy'
import type { RuntimeClientSettingsUpdate } from '../../../client/settings/runtime-client-settings-shape'
import { PAIRED_DESKTOP_ONLY_HOST_SETTING_KEYS } from '../../../../../shared/settings/host-owned-settings'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import { requirePersonInteractionCaller } from '../structured-sessions/conversation/structured-agent-session-prompt-response'

export const CHANGE_AGENT_LAUNCH = 'change the permission or arguments agents start with'

export const isPairedDesktopPerson = (ctx: RpcContext): boolean =>
  ctx.callerScope?.kind === 'runtime-paired' &&
  !ctx.callerScope.browser &&
  ctx.caller?.kind === 'paired-device' &&
  isPersonCaller(ctx)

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
  if (
    params.nativeChatPermissionMode !== undefined ||
    params.agentDefaultArgs !== undefined ||
    params.agentDefaultEnv !== undefined
  ) {
    requirePersonInteractionCaller(context, CHANGE_AGENT_LAUNCH)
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
