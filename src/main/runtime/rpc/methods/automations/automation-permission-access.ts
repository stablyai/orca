import type {
  Automation,
  AutomationBotTarget,
  AutomationUpdateInput
} from '../../../../../shared/automations/automation-definition'
import {
  hasProtectedBotPermission,
  isEligibleForBotPermissionOverride,
  mergeBotTargetPermission
} from '../../../../../shared/automations/bot-automation-permission'
import { botShareScopeOf } from '../../../../bots/team-share/bot-share-chats'
import { isAgentRpcCaller } from '../../callers/rpc-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../core'

const OWNER_APP_ONLY_REFUSAL =
  'Only the owner in the Orca desktop or mobile app can configure, edit, delete, or run an automation with an independent permission override.'
const INELIGIBLE_PERMISSION_REFUSAL =
  'Independent permission overrides are only supported for scheduled bot automations that run in a new conversation.'
const CLEAR_BEFORE_TRANSITION_REFUSAL =
  'This automation has an independent permission override. Clear the permission override before switching to a chat, adding events or a wait, or removing its schedule.'

/** True only for the host owner's local desktop, direct paired phone, or paired desktop app. */
export function isOwnerAppCaller(
  context: Pick<
    RpcContext,
    | 'caller'
    | 'callerScope'
    | 'plugin'
    | 'pairedDeviceParentId'
    | 'clientKind'
    | 'peerDesktops'
    | 'delegatedMobileDevices'
    | 'pairedDesktopMobileOffers'
    | 'deviceSelf'
  >
): boolean {
  if (
    !context.caller ||
    isAgentRpcCaller(context.caller) ||
    context.plugin !== undefined ||
    Boolean(botShareScopeOf(context)) ||
    context.pairedDeviceParentId !== undefined
  ) {
    return false
  }
  const scope = context.callerScope
  if (context.caller.kind === 'desktop') {
    return scope?.kind === 'owner'
  }
  if (context.caller.kind !== 'paired-device') {
    return false
  }
  if (scope?.kind === 'mobile') {
    return scope.delegated !== true
  }
  if (scope?.kind === 'runtime-paired') {
    return (
      scope.browser !== true &&
      (context.clientKind === 'runtime' ||
        context.peerDesktops !== undefined ||
        context.delegatedMobileDevices !== undefined ||
        context.pairedDesktopMobileOffers !== undefined ||
        context.deviceSelf?.clientInstanceId() !== undefined)
    )
  }
  return false
}

export function assertBotPermissionCreateAllowed(
  input: Pick<Automation, 'dtstart' | 'on' | 'once'> & { bot?: AutomationBotTarget },
  context: RpcContext
): void {
  if (!hasProtectedBotPermission(input.bot)) {
    return
  }
  if (!isOwnerAppCaller(context)) {
    throw new InvalidArgumentError(OWNER_APP_ONLY_REFUSAL)
  }
  if (!isEligibleForBotPermissionOverride(input)) {
    throw new InvalidArgumentError(INELIGIBLE_PERMISSION_REFUSAL)
  }
}

export function assertBotPermissionUpdateAllowed(
  current: Automation,
  updates: Pick<AutomationUpdateInput, 'bot' | 'dtstart' | 'on' | 'once'>,
  context: RpcContext
): { allowClearBotPermission: boolean } {
  const currentProtected = hasProtectedBotPermission(current.bot)
  const incomingHasKey = Boolean(
    updates.bot &&
    Object.hasOwn(updates.bot, 'permissionMode') &&
    updates.bot.permissionMode !== undefined
  )
  const owner = isOwnerAppCaller(context)
  if ((currentProtected || incomingHasKey) && !owner) {
    throw new InvalidArgumentError(OWNER_APP_ONLY_REFUSAL)
  }
  const allowClearBotPermission = owner && incomingHasKey && updates.bot?.permissionMode === null
  const mergedBot =
    current.bot && updates.bot
      ? mergeBotTargetPermission(current.bot, updates.bot, { allowClear: allowClearBotPermission })
      : (updates.bot ?? current.bot)
  const merged = {
    bot: mergedBot,
    dtstart: updates.dtstart !== undefined ? updates.dtstart : current.dtstart,
    on: updates.on !== undefined ? updates.on : current.on,
    once: updates.once !== undefined ? updates.once : current.once
  }
  if (hasProtectedBotPermission(merged.bot) && !isEligibleForBotPermissionOverride(merged)) {
    // Allow clearing or updating non-trigger fields on an already-ineligible legacy stored record,
    // while refusing any edit that introduces or keeps an ineligible transition.
    const wasAlreadyIneligible = currentProtected && !isEligibleForBotPermissionOverride(current)
    const changedTriggerOrTarget =
      updates.bot !== undefined ||
      updates.dtstart !== undefined ||
      updates.on !== undefined ||
      updates.once !== undefined
    if (!wasAlreadyIneligible || changedTriggerOrTarget) {
      throw new InvalidArgumentError(
        currentProtected ? CLEAR_BEFORE_TRANSITION_REFUSAL : INELIGIBLE_PERMISSION_REFUSAL
      )
    }
  }
  return { allowClearBotPermission }
}

export function assertBotPermissionProtectedActionAllowed(
  automation: Pick<Automation, 'bot'>,
  context: RpcContext
): void {
  if (hasProtectedBotPermission(automation.bot) && !isOwnerAppCaller(context)) {
    throw new InvalidArgumentError(OWNER_APP_ONLY_REFUSAL)
  }
}
