import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { automationCanonicalLaunchSetup } from '#shared/automations/launch/automation-canonical-launch-setup'
import type {
  AutomationLaunchSetup,
  AutomationLaunchSetupPatch
} from '#shared/automations/launch/automation-launch-types'
import { InvalidArgumentError, type RpcContext } from '../core'
import { isPersonRpcCaller } from './rpc-caller-identity'

type Caller = Pick<RpcContext, 'caller' | 'plugin' | 'orchestrationCaller'>
/** Launches read a permission under either key. */
type PermissionOptions = Readonly<{ permissionMode?: string; mode?: string | null }> | undefined

export function requirePersonInteractionCaller(ctx: Caller, action: string): void {
  if (!isPersonRpcCaller(ctx) || ctx.orchestrationCaller !== undefined) {
    throw new InvalidArgumentError(`Only a person using Orca desktop or mobile can ${action}.`)
  }
}

/** Ask is the one permission that never gives an agent more access. */
function namesMoreThanAsk(options: PermissionOptions): boolean {
  return [options?.permissionMode, options?.mode].some(
    (mode) => mode !== undefined && mode !== 'ask'
  )
}

/** Programs start agents with the permission from Settings, or Ask. */
export function requirePersonForLaunchPermission(
  ctx: Caller,
  options: readonly PermissionOptions[],
  agentArgs?: string | null
): void {
  // Arguments replace the user's own and can carry a permission flag.
  if (agentArgs !== undefined || options.some(namesMoreThanAsk)) {
    requirePersonInteractionCaller(ctx, 'choose the permission or arguments an agent starts with')
  }
}

/** The same for the agent a workspace create starts. */
export function requirePersonForStartupPermission(
  ctx: Caller,
  create: {
    startupAgentArgs?: string | null
    startupSessionOptions?: PermissionOptions
    startupLaunchPreferences?: PermissionOptions
  }
): void {
  requirePersonForLaunchPermission(
    ctx,
    [create.startupSessionOptions, create.startupLaunchPreferences],
    create.startupAgentArgs
  )
}

/** Programs save automations with the permission from Settings, the one already saved, or Ask. */
export function requirePersonForAutomationPermission(
  ctx: Caller,
  input: { agentId?: TuiAgent; launchSetupPatch?: AutomationLaunchSetupPatch },
  current?: AutomationLaunchSetup & { agentId: TuiAgent; launchSetup?: AutomationLaunchSetup }
): void {
  const { choices, copy, sources, arguments: args } = input.launchSetupPatch ?? {}
  // Another agent drops the saved setup, and with it a permission below the Settings one.
  const dropped =
    current && input.agentId && input.agentId !== current.agentId
      ? automationCanonicalLaunchSetup(current)
      : undefined
  const kept =
    dropped?.launchPreferences?.permissionMode ?? dropped?.launchPreferences?.options?.mode
  if (
    namesMoreThanAsk({ permissionMode: choices?.permissionMode, mode: choices?.options?.mode }) ||
    (args && args.kind !== 'legacy-extras') ||
    sources?.arguments ||
    sources?.retiredChoices?.some((key) => key === 'permissionMode' || key === 'options.mode') ||
    copy ||
    (kept && kept !== 'full-access') ||
    dropped?.agentArgs !== undefined
  ) {
    requirePersonInteractionCaller(ctx, "change an automation's permission or arguments")
  }
}
