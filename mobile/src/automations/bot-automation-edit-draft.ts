// An agent's automation as its phone editor holds it, and the update a save sends, as the desktop's.
import { AutomationBotTarget } from '../../../src/shared/rpc-contract/automation-bot-params'
import type { AutomationBotTarget as BotTarget } from '../../../src/shared/automations/automation-definition'
import type { RpcSendParams } from '../../../src/shared/rpc-contract/rpc-send-params'
import {
  hasAutomationSchedule,
  type AutomationEventSource
} from '../../../src/shared/automation-event-triggers'
import {
  botSchedulePatch,
  isSameBotTarget,
  trimmedBotTarget
} from '../../../src/shared/automations/bot-automation-target-edit'
import { AUTOMATION_BOT_PERMISSION_MODE_RUNTIME_CAPABILITY } from '../../../src/shared/automations/automation-runtime-capabilities'
import {
  botTargetForUpdate,
  hasProtectedBotPermission,
  isNewBotRunsIn
} from '../../../src/shared/automations/bot-automation-permission'
import { readHostStatusReply, sendHostStatusRead } from '../query/host-status-query'
import { readProbedHostCapabilities } from '../transport/connection/host-status-probe-operations'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import type { Translate } from '../i18n/mobile-i18n'
import type { MobileAutomation } from './automation-reply-schema'

export {
  mobileBotPermissionCopy,
  resolveMobileBotPermissionView,
  type MobileBotPermissionView
} from './bot-automation-permission-view'

export type SavedBotTrigger = { id: string; source: AutomationEventSource; event?: string }

export function savedBotTriggers(automation: MobileAutomation): SavedBotTrigger[] {
  const on: unknown = automation.on
  return Array.isArray(on)
    ? on.filter(
        (trigger): trigger is SavedBotTrigger =>
          typeof trigger === 'object' &&
          trigger !== null &&
          'source' in trigger &&
          typeof trigger.source === 'string' &&
          'id' in trigger &&
          typeof trigger.id === 'string'
      )
    : []
}

export type BotAutomationDraft = {
  name: string
  prompt: string
  /** Null when this build can't read the saved target; then the save leaves it as it is. */
  target: BotTarget | null
  /** "Only on events" (or "Never" once its events are gone): no schedule. */
  eventsOnly: boolean
  rrule: string
}

/** True when the raw stored bot target carries any permissionMode key, even if other fields fail parsing. */
export function hasRawProtectedBotPermission(automation: MobileAutomation): boolean {
  const raw = automation.bot
  return typeof raw === 'object' && raw !== null && hasProtectedBotPermission(raw)
}

/** Its saved target, or null when it isn't one this build can read. Fills omitted runsIn as 'new' without coercing unknown values, and retains unknown permissionMode so the owner can clear it. */
export function savedBotTarget(automation: MobileAutomation): BotTarget | null {
  const raw = automation.bot
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  const normalizedRaw =
    Object.getOwnPropertyDescriptor(raw, 'runsIn')?.value === undefined
      ? { ...raw, runsIn: 'new' }
      : raw
  const direct = AutomationBotTarget.safeParse(normalizedRaw)
  if (direct.success) {
    return direct.data
  }
  if (!Object.hasOwn(normalizedRaw, 'permissionMode')) {
    return null
  }
  const rest = Object.fromEntries(
    Object.entries(normalizedRaw).filter(([key]) => key !== 'permissionMode')
  )
  const parsed = AutomationBotTarget.safeParse(rest)
  if (!parsed.success) {
    return null
  }
  const stored: unknown = Object.getOwnPropertyDescriptor(normalizedRaw, 'permissionMode')?.value
  if (stored === undefined) {
    return parsed.data
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Retains a malformed persisted permissionMode so mobile UI can display and clear it.
  return { ...parsed.data, permissionMode: stored as BotTarget['permissionMode'] }
}

export function botAutomationDraft(automation: MobileAutomation): BotAutomationDraft {
  const eventsOnly = !hasAutomationSchedule(automation)
  return {
    name: automation.name,
    prompt: automation.prompt,
    target: savedBotTarget(automation),
    eventsOnly,
    rrule: eventsOnly ? '0 9 * * 1-5' : automation.rrule
  }
}

export function botAutomationChanged(saved: MobileAutomation, draft: BotAutomationDraft): boolean {
  // Any start time stands in: a schedule's time is sent only when its rule changed.
  return Object.keys(botAutomationUpdates(saved, draft, 0)).length > 0
}

/** True when saving touches or preserves a protected per-automation permissionMode (4 sensitive cases). */
export function requiresBotPermissionModeCapability(
  saved: MobileAutomation,
  draft: BotAutomationDraft
): boolean {
  return (
    hasProtectedBotPermission(draft.target) ||
    hasProtectedBotPermission(savedBotTarget(saved)) ||
    hasRawProtectedBotPermission(saved)
  )
}

/** Reads cached connection capabilities to decide whether to show the permission override section. */
export async function readBotPermissionHostSupported(client: RpcClient): Promise<boolean> {
  try {
    const capabilities = readProbedHostCapabilities(await readHostStatusReply(client))
    return capabilities?.includes(AUTOMATION_BOT_PERMISSION_MODE_RUNTIME_CAPABILITY) === true
  } catch {
    return false
  }
}

/** Blocks handing off a saved automation to bot chat while its persisted definition still carries a permission override. */
export function runMobileBotEventChatHandoff(
  saved: MobileAutomation,
  t: Translate,
  actions: { onBlocked: (message: string) => void; onProceed: () => void }
): boolean {
  if (hasRawProtectedBotPermission(saved)) {
    actions.onBlocked(
      t(
        'automations.botTarget.permissionClearAndSaveBeforeEvents',
        'Clear and save the permission override before adding or editing event triggers.'
      )
    )
    return false
  }
  actions.onProceed()
  return true
}

/** Runs transition and fresh-host-capability checks before saving a permission-sensitive bot automation. */
export async function checkBotPermissionBeforeSave(
  client: RpcClient,
  saved: MobileAutomation,
  draft: BotAutomationDraft,
  hasEvents: boolean,
  t: Translate
): Promise<string | null> {
  if (
    draft.target &&
    hasProtectedBotPermission(draft.target) &&
    (!isNewBotRunsIn(draft.target.runsIn) ||
      draft.eventsOnly ||
      hasEvents ||
      saved.once !== undefined)
  ) {
    return t(
      'automations.botTarget.permissionClearBeforeChange',
      'Clear the permission override before switching to a chat, adding events, or removing the schedule.'
    )
  }
  if (!(await assertBotPermissionHostSupportedForSave(client, saved, draft))) {
    return t(
      'automations.botTarget.permissionHostUpdateRequired',
      'Saving an independent permission override requires a newer Orca server. Update the host and try again.'
    )
  }
  return null
}

/** Verifies fresh direct host capabilities before sending any permission-sensitive bot automation write. */
export async function assertBotPermissionHostSupportedForSave(
  client: RpcClient,
  saved: MobileAutomation,
  draft: BotAutomationDraft
): Promise<boolean> {
  if (!requiresBotPermissionModeCapability(saved, draft)) {
    return true
  }
  const capabilities = readProbedHostCapabilities(
    await sendHostStatusRead(client, { failWhenDisconnected: true })
  )
  return capabilities?.includes(AUTOMATION_BOT_PERMISSION_MODE_RUNTIME_CAPABILITY) === true
}

/** What a save sends: only what changed, so a deleted agent's automation can still be renamed. */
export function botAutomationUpdates(
  saved: MobileAutomation,
  draft: BotAutomationDraft,
  now: number
): RpcSendParams<'automation.update'>['updates'] {
  const target = draft.target ? trimmedBotTarget(draft.target) : null
  const savedTarget = savedBotTarget(saved) ?? undefined
  return {
    ...(draft.name.trim() !== saved.name.trim() ? { name: draft.name.trim() } : {}),
    ...(draft.prompt.trim() !== saved.prompt.trim() ? { prompt: draft.prompt.trim() } : {}),
    ...(target && !isSameBotTarget(savedTarget, target)
      ? { bot: botTargetForUpdate(savedTarget, target) }
      : {}),
    ...botSchedulePatch(draft.eventsOnly, saved, { rrule: draft.rrule, dtstart: now })
  }
}
