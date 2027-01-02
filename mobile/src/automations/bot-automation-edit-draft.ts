// An agent's automation as its phone editor holds it, and the update a save sends, as the desktop's.
import { AutomationBotTarget } from '../../../src/shared/rpc-contract/automation-bot-params'
import type { AutomationBotTarget as BotTarget } from '../../../src/shared/automations/automation-definition'
import type { RpcSendParams } from '../../../src/shared/rpc-contract/rpc-send-params'
import { hasAutomationSchedule } from '../../../src/shared/automation-event-triggers'
import {
  botSchedulePatch,
  isSameBotTarget,
  trimmedBotTarget
} from '../../../src/shared/automations/bot-automation-target-edit'
import type { AutomationRunsOn } from '#shared/automations/automation-runs-on'
import type { MobileAutomation } from './automation-reply-schema'

export type BotAutomationDraft = {
  name: string
  prompt: string
  /** Null when this build can't read the saved target; then the save leaves it as it is. */
  target: BotTarget | null
  /** "Only on events" (or "Never" once its events are gone): no schedule. */
  eventsOnly: boolean
  rrule: string
  /** Its own fleet choice; null follows its agent's. */
  runsOn: AutomationRunsOn | null
}

/** Its saved target, or null when it isn't one this build can read. */
export function savedBotTarget(automation: MobileAutomation): BotTarget | null {
  const parsed = AutomationBotTarget.safeParse(automation.bot)
  return parsed.success ? parsed.data : null
}

export function botAutomationDraft(automation: MobileAutomation): BotAutomationDraft {
  const eventsOnly = !hasAutomationSchedule(automation)
  return {
    name: automation.name,
    prompt: automation.prompt,
    target: savedBotTarget(automation),
    eventsOnly,
    rrule: eventsOnly ? '0 9 * * 1-5' : automation.rrule,
    runsOn: automation.runsOn ?? null
  }
}

export function botAutomationChanged(saved: MobileAutomation, draft: BotAutomationDraft): boolean {
  // Any start time stands in: a schedule's time is sent only when its rule changed.
  return Object.keys(botAutomationUpdates(saved, draft, 0)).length > 0
}

/** The form on a newer record: what was not edited here shows what the computer has now. */
export function rebasedBotAutomationDraft(
  draft: BotAutomationDraft,
  from: MobileAutomation,
  to: MobileAutomation
): BotAutomationDraft {
  const { name, prompt, bot, ...schedule } = botAutomationUpdates(from, draft, 0)
  // Keep a mid-word trailing space when the saved name itself didn't change.
  const keepName =
    name !== undefined || (draft.name !== from.name && to.name.trim() === from.name.trim())
  return {
    ...botAutomationDraft(to),
    ...(keepName ? { name: draft.name } : {}),
    ...(prompt !== undefined ? { prompt: draft.prompt } : {}),
    ...(bot ? { target: draft.target } : {}),
    ...(Object.keys(schedule).length > 0
      ? { eventsOnly: draft.eventsOnly, rrule: draft.rrule }
      : {})
  }
}

/** What a save sends: only what changed, so a deleted agent's automation can still be renamed. */
export function botAutomationUpdates(
  saved: MobileAutomation,
  draft: BotAutomationDraft,
  now: number
): RpcSendParams<'automation.update'>['updates'] {
  const target = draft.target ? trimmedBotTarget(draft.target) : null
  return {
    ...(draft.name.trim() !== saved.name.trim() ? { name: draft.name.trim() } : {}),
    ...(draft.prompt !== saved.prompt ? { prompt: draft.prompt } : {}),
    ...(target && !isSameBotTarget(savedBotTarget(saved) ?? undefined, target)
      ? { bot: target }
      : {}),
    ...botSchedulePatch(draft.eventsOnly, saved, { rrule: draft.rrule, dtstart: now }),
    ...runsOnPatch(saved.runsOn ?? null, draft.runsOn)
  }
}

function runsOnPatch(
  saved: AutomationRunsOn | null,
  draft: AutomationRunsOn | null
): { runsOn?: AutomationRunsOn | null } {
  if (saved?.on === draft?.on && (saved?.retries ?? 0) === (draft?.retries ?? 0)) {
    return {}
  }
  return { runsOn: draft }
}
