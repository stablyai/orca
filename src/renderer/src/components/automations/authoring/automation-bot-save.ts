import type {
  Automation,
  AutomationBotTarget,
  AutomationCreateInput,
  AutomationUpdateInput
} from '#shared/automations/automation-definition'
import { translate } from '@/i18n/i18n'
import { listAutomationsForTarget } from '../hosts/automation-host-client'
import {
  dispatchAutomationReread,
  type AutomationActionNotice
} from '../hosts/automation-row-action-dispatch'
import {
  automationCreateHostFor,
  automationCreateHostStableKey,
  resolveAutomationCreateDestination
} from './automation-create-destination'
import { buildDraftSchedule, draftEdits } from './automation-draft-model'
import {
  createAutomationOnDestination,
  saveExistingAutomation
} from './automation-orca-save-operations'
import { completeAutomationSave } from './automation-save-completion'
import type { AutomationSaveContext } from './automation-save-context'
import { showAutomationValidationError } from './automation-validation'
import {
  botSchedulePatch,
  isSameBotResultsTarget,
  isSameBotRun,
  isSameBotTarget,
  trimmedBotTarget
} from '#shared/automations/bot-automation-target-edit'
import { botAutomationSetup } from '#shared/bots/settings/bot-agent-setup'
import { isBotAgent } from '#shared/bot-types'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import { automationHostRecoveryActions } from '../hosts/automation-host-status-descriptors'

/** Why the bot's host can't hold a new automation, with the repair that can help: an old server needs updating, not Retry. */
function botHostUnavailableNotice(
  botHost: AutomationHostCatalogEntry | null
): AutomationActionNotice {
  const recovery = botHost ? automationHostRecoveryActions(botHost).authority : null
  if (botHost && recovery === 'update-server') {
    return {
      message: translate(
        'automations.botTarget.hostNeedsUpdate',
        'Update the Orca server on {host} so its bots can have automations.'
      ).replace('{host}', () => botHost.authorityLabel),
      recovery,
      severity: 'owner'
    }
  }
  return {
    message: translate(
      'automations.botTarget.hostUnavailable',
      "The bot's computer can't hold a new automation yet. Try again in a moment."
    ),
    recovery: recovery ?? 'retry',
    severity: 'owner'
  }
}

/** Omit unchanged targets so a deleted bot's automation can still be renamed. Null means conflict. */
export function botTargetPatch(
  opened: AutomationBotTarget | null | undefined,
  bot: AutomationBotTarget,
  current: AutomationBotTarget | undefined
): Pick<AutomationUpdateInput, 'bot'> | null {
  const base = opened && trimmedBotTarget(opened)
  if (!base || !current) {
    return isSameBotTarget(base ?? current, bot) ? {} : { bot }
  }
  const threadConflict =
    (bot.resultsTo === 'thread' || current.resultsTo === 'thread') &&
    (bot.runsIn !== current.runsIn || bot.chat?.sessionId !== current.chat?.sessionId)
  if (
    (bot.botId !== current.botId || threadConflict) &&
    !isSameBotTarget(base, bot) &&
    !isSameBotTarget(base, current)
  ) {
    return null
  }
  const pick = (same: (a: AutomationBotTarget, b: AutomationBotTarget) => boolean) => {
    if (same(base, bot) || same(current, bot)) {
      return current
    }
    return same(base, current) ? bot : null
  }
  const run = pick(isSameBotRun)
  const results = pick(isSameBotResultsTarget)
  const reaction = pick((a, b) => Boolean(a.letBotReact) === Boolean(b.letBotReact))
  if (!run || !results || !reaction) {
    return null
  }
  if (run === current && results === current && reaction === current) {
    return {}
  }
  const { chat: _chat, agentSetup: _setup, ...saved } = current
  return {
    bot: {
      ...saved,
      botId: run.botId,
      runsIn: run.runsIn,
      ...(run.runsIn === 'chat' && run.chat ? { chat: run.chat } : {}),
      ...(run.runsIn === 'new' && run.agentSetup ? { agentSetup: run.agentSetup } : {}),
      resultsTo: results.resultsTo,
      ...(reaction === bot ? { letBotReact: bot.letBotReact } : {})
    }
  }
}

/** Saves an automation that runs as a bot; it lives beside its bot, on the bot's host. */
export async function saveBotAutomation(
  context: AutomationSaveContext,
  target: AutomationBotTarget,
  time: { hour: number; minute: number; now: number }
): Promise<void> {
  const { local, destination } = context
  const { draft, draftAtOpen, editingAutomationId, editingRowKey } = local
  const bot = trimmedBotTarget(target)
  const { timezone, rrule, missedRunGraceMinutes } = buildDraftSchedule(draft, time)

  if (editingAutomationId !== null) {
    const reread = await dispatchAutomationReread(
      destination.automationDispatchContext,
      { rowKey: editingRowKey ?? '', automationId: editingAutomationId },
      async () =>
        (
          await listAutomationsForTarget(destination.automationHostTarget ?? { kind: 'local' })
        ).find((automation) => automation.id === editingAutomationId) ?? null
    )
    const botEdited = !draftAtOpen?.bot || !isSameBotTarget(trimmedBotTarget(draftAtOpen.bot), bot)
    if (!reread.ok && (botEdited || reread.notice.severity === 'owner')) {
      local.setEditorNotice(reread.notice)
      return
    }
    if (botEdited && reread.ok && !reread.value) {
      showAutomationValidationError(
        local,
        translate(
          'automations.botTarget.unavailable',
          'This automation is no longer available. Refresh and try again.'
        )
      )
      return
    }
    const current: Automation | null =
      (reread.ok ? reread.value : null) ??
      local.automations.find((automation) => automation.id === editingAutomationId) ??
      null
    // Use the opened draft for edit intent, not a row that could have changed while editing.
    const { edited, scheduleEdited: scheduleFieldsEdited } = draftEdits(draft, draftAtOpen)
    const scheduleEdited = edited('eventsOnly') || (!draft.eventsOnly && scheduleFieldsEdited)
    const targetPatch = botTargetPatch(draftAtOpen?.bot, bot, current?.bot)
    if (!targetPatch) {
      showAutomationValidationError(
        local,
        translate(
          'automations.botTarget.editConflict',
          'Another edit changed these bot settings. Reopen the automation to review the changes before saving.'
        )
      )
      return
    }
    const updates: AutomationUpdateInput = {
      ...(edited('name') ? { name: draft.name } : {}),
      ...(edited('prompt') ? { prompt: draft.prompt } : {}),
      ...targetPatch,
      ...(edited('missedRunGraceMinutes') ? { missedRunGraceMinutes } : {}),
      ...(scheduleEdited
        ? botSchedulePatch(draft.eventsOnly === true, current, {
            rrule,
            dtstart: time.now,
            timezone
          })
        : {})
    }
    const saved = await saveExistingAutomation(
      context,
      editingAutomationId,
      current,
      updates,
      undefined,
      destination.automationHostTarget,
      editingRowKey
    )
    if (!saved.ok) {
      local.setEditorNotice(saved.notice)
      return
    }
    await completeAutomationSave(context, saved.value, null, false)
    return
  }

  // Like the CLI's --bot, the automation lives on the host that runs its bot.
  const botHost = automationCreateHostFor(
    destination.createDestination.control.entries,
    automationCreateHostStableKey(draft.botHostId)
  )
  const here = resolveAutomationCreateDestination(botHost)
  if (here.status !== 'ready') {
    // Recovery acts on the bot's host, not the Host picker the bot form hides.
    local.setEditorNoticeHost(botHost)
    local.setEditorNotice(botHostUnavailableNotice(botHost))
    return
  }
  const input: AutomationCreateInput = {
    name: draft.name,
    prompt: draft.prompt,
    // The host records the agent runs start on; the draft holds the bot's.
    agentId: isBotAgent(draft.agentId)
      ? botAutomationSetup(bot, { agent: draft.agentId }).agent
      : draft.agentId,
    bot,
    projectId: '',
    workspaceMode: 'existing',
    timezone,
    rrule,
    dtstart: time.now,
    missedRunGraceMinutes
  }
  const saved = await createAutomationOnDestination(
    here.authority,
    input,
    here,
    destination.invalidateWrittenHost
  )
  if (!saved.ok) {
    local.setEditorNotice(saved.notice)
    local.setEditorNoticeHost(botHost)
    return
  }
  await completeAutomationSave(context, saved.value, null, false)
}
