import type { AutomationUpdateInput } from '#shared/automations/automation-definition'
import { hasAutomationSchedule } from '#shared/automation-event-triggers'
import type { WorkspaceRunContext } from '#shared/work-items/task-source-context'
import type { CommandHandler } from '../dispatch/dispatch'
import {
  formatAutomationList,
  formatAutomationRemoved,
  formatAutomationRun,
  formatAutomationShow,
  printAutomationResult,
  type AutomationShowPayload
} from './automation-format'
import { formatAutomationRuns, formatAutomationRunsPage } from './automation-runs-format'
import { printResult } from '../output/command-result-output'
import {
  getOptionalNonNegativeIntegerFlag,
  getOptionalPromptFlag,
  getOptionalStringFlag,
  getPresentStringFlag,
  getPromptFlag,
  getRequiredStringFlag
} from '../arguments/flags'
import { getOptionalPositiveIntegerValueFlag } from '../orchestration/numeric-flags'
import {
  createRepoAutomation,
  resolveAutomationDestination,
  type AutomationCreateParams
} from './automation-destination'
import {
  AUTOMATION_RUNS_PAGE_SIZE,
  automationRunsRpc,
  readAllAutomationRuns,
  readAutomationRunsPage
} from './automation-runs-paging'
import { RuntimeClientError } from '../runtime/connection/types'
import { resolveCurrentWorktreeSelector } from '../workspace-selection/workspace-selector'
import { getExplicitTarget } from './automation-target-flags'
import {
  getBaseBranchFlag,
  getEnabledFlag,
  getOptionalProviderFlag,
  getProviderFlag,
  getReuseSessionFlag,
  getScheduleFlag,
  getSourceContextFlag,
  getWorkspaceModeFlag
} from './automation-handler-flags'
import { getExtraAgentArgsFlag } from './automation-extra-agent-args-flag'
import { getPrecheckFlag, readPrecheckFlags, resolvePrecheck } from './automation-precheck-flag'
import { assertAutomationFieldsSupported } from './automation-host-support'
import { assertAutomationSetupMode, getAutomationSetupFlag } from './automation-setup-flag'
import { getTimezoneFlags } from './automation-timezone-flag'
import { AUTOMATION_RUN_CANCEL_HANDLERS } from './automation-run-cancel-cli'
import {
  createBotAutomation,
  editedBotTarget,
  editNeedsBot,
  getBotTargetEditFlags,
  getBotTargetFlags,
  resolveBotAgentSetupEdit
} from './automation-bot-create'
import { findBot } from '../bots/bot-client'
import { writeStdoutLine } from '../output/stdout-line'
import { printSavedAutomation } from '../webhooks/webhooks'
import {
  AUTOMATION_EVENT_TRIGGER_HANDLERS,
  getCreateScheduleFlag,
  getEventTriggersFlag,
  withWontFire
} from './automation-event-triggers-cli'
import { callerChat } from './automation-caller-chat'
import { getOnceFlags } from './automation-once-flag'
import { watchPrCreateFlags } from './automation-watch-pr'
import { readScheduleHealth, scheduleHealthOptions } from './automation-schedule-health'

type AutomationUpdateParams = AutomationUpdateInput & {
  repo?: string
  workspace?: string
}

async function resolveDefaultTarget(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: Parameters<CommandHandler>[0]['client']
): Promise<{ repo?: string; workspace?: string; runContext?: WorkspaceRunContext }> {
  const target = await getExplicitTarget(flags, cwd, client)
  if (target.repo || target.workspace || client.isRemote) {
    return target
  }
  try {
    return { workspace: await resolveCurrentWorktreeSelector(cwd, client, 'workspace') }
  } catch (error) {
    if (error instanceof RuntimeClientError && error.code === 'selector_ambiguous') {
      throw error
    }
    return {}
  }
}

// Read the authoritative owner for fencing; older hosts omit it and impose no precondition.
async function resolveAutomationMutationState(
  client: Parameters<CommandHandler>[0]['client'],
  id: string
): Promise<AutomationShowPayload> {
  const result = await client.call('automation.show', { id })
  return result.result
}

export const AUTOMATION_HANDLERS: Record<string, CommandHandler> = {
  ...AUTOMATION_EVENT_TRIGGER_HANDLERS,
  ...AUTOMATION_RUN_CANCEL_HANDLERS,
  'automations list': async ({ client, json }) => {
    const listed = await client.call('automation.list')
    printAutomationResult(await withWontFire(client, listed), json, formatAutomationList)
  },
  'automations show': async ({ flags, client, json }) => {
    const options = scheduleHealthOptions(flags)
    const result = await client.call('automation.show', {
      id: getRequiredStringFlag(flags, 'id')
    })
    if (options) {
      const scheduleHealth = await readScheduleHealth(client, result.result.automation, options)
      const { state, completed, noWork, slots } = scheduleHealth
      printAutomationResult(
        { ...result, result: { ...result.result, scheduleHealth } },
        json,
        (value) =>
          [
            formatAutomationShow(value),
            `schedule health: ${state} (${slots.length}/${options.slots} slots, ${completed} completed, ${noWork} no work)`,
            ...slots.map(
              (slot) => `  ${new Date(slot.scheduledFor).toISOString()}  ${slot.outcome}`
            )
          ].join('\n')
      )
      return
    }
    printAutomationResult(result, json, formatAutomationShow)
  },
  'automations create': async ({ flags, client, cwd, json }) => {
    const setupDecision = getAutomationSetupFlag(flags)
    const on = getEventTriggersFlag(flags)
    const once = getOnceFlags(flags)
    const schedule = getCreateScheduleFlag(flags, on, once)
    const bot = await getBotTargetFlags(flags, client, on, schedule, once)
    if (!bot && flags.has('item')) {
      throw new RuntimeClientError('invalid_argument', "--item goes with --bot: a bot's own item")
    }
    if (bot) {
      const saved = await createBotAutomation(client, flags, bot, schedule, on, once)
      printSavedAutomation(saved, json, on, bot.bot.paused)
      return
    }
    const target = await resolveDefaultTarget(flags, cwd, client)
    const sourceContext = getSourceContextFlag(flags)
    const workspaceMode =
      getWorkspaceModeFlag(flags) ?? (target.workspace ? 'existing' : 'new_per_run')
    assertAutomationSetupMode(setupDecision, workspaceMode, flags)
    // Built before the destination read so a contradictory flag still fails without a runtime call.
    const create = {
      name: getRequiredStringFlag(flags, 'name'),
      prompt: getPromptFlag(flags),
      precheck: getPrecheckFlag(flags),
      agentId: getProviderFlag(flags),
      extraAgentArgs: getExtraAgentArgsFlag(flags),
      ...(setupDecision !== undefined ? { setupDecision } : {}),
      ...(target.runContext ? { runContext: target.runContext } : {}),
      ...(sourceContext !== undefined ? { sourceContext } : {}),
      repo: target.repo,
      workspace: target.workspace,
      workspaceMode,
      baseBranch: getBaseBranchFlag(flags) ?? undefined,
      reuseSession: getReuseSessionFlag(flags),
      ...getTimezoneFlags(flags),
      enabled: getEnabledFlag(flags),
      missedRunGraceMinutes: getOptionalNonNegativeIntegerFlag(flags, 'missed-run-grace-minutes'),
      ...schedule
    } satisfies AutomationCreateParams
    const result = await createRepoAutomation(client, target, create)
    printAutomationResult(result, json, formatAutomationShow)
  },
  // The same create, with the rules and deadline a pull request watch stands for.
  'automations watch-pr': async (context) => {
    const selector = getOptionalStringFlag(context.flags, 'bot')
    if (!selector) {
      throw new RuntimeClientError('invalid_argument', 'watch-pr needs --bot <name>')
    }
    const { githubCiFinished } = await findBot(context.client, selector)
    const flags = watchPrCreateFlags(context.flags, Date.now(), githubCiFinished === true)
    await AUTOMATION_HANDLERS['automations create']({ ...context, flags })
  },
  'automations edit': async ({ flags, client, cwd, json }) => {
    const setupDecision = getAutomationSetupFlag(flags)
    const target = await getExplicitTarget(flags, cwd, client)
    // `--trigger none` on edit leaves only the automation's events to start it.
    const schedule = getScheduleFlag(flags, { allowEventOnly: true })
    const on = getEventTriggersFlag(flags)
    const botEdits = getBotTargetEditFlags(flags)
    const agentEdit = await resolveBotAgentSetupEdit(client, flags)
    const sourceContext = getSourceContextFlag(flags)
    const id = getRequiredStringFlag(flags, 'id')
    // Built before the owner read so a contradictory flag still fails without a runtime call.
    const precheckFlags = readPrecheckFlags(flags)
    const updates = {
      name: getPresentStringFlag(flags, 'name'),
      prompt: getOptionalPromptFlag(flags),
      agentId: getOptionalProviderFlag(flags),
      extraAgentArgs: getExtraAgentArgsFlag(flags),
      ...(setupDecision !== undefined ? { setupDecision } : {}),
      ...(target.runContext ? { runContext: target.runContext } : {}),
      ...(sourceContext !== undefined ? { sourceContext } : {}),
      repo: target.repo,
      workspace: target.workspace,
      workspaceMode: getWorkspaceModeFlag(flags),
      baseBranch: getBaseBranchFlag(flags),
      reuseSession: getReuseSessionFlag(flags),
      ...getTimezoneFlags(flags),
      enabled: getEnabledFlag(flags),
      missedRunGraceMinutes: getOptionalNonNegativeIntegerFlag(flags, 'missed-run-grace-minutes'),
      ...(on ? { on } : {}),
      ...schedule
    } satisfies AutomationUpdateParams
    await assertAutomationFieldsSupported(client, updates)
    const before = await resolveAutomationMutationState(client, id)
    const { owner: expectedOwner, automation: current } = before
    const precheck = resolvePrecheck(precheckFlags, current.precheck)
    const once = getOnceFlags(flags, current)
    assertAutomationSetupMode(
      setupDecision,
      updates.workspaceMode ?? (target.workspace ? 'existing' : current.workspaceMode)
    )
    // The host takes the whole target, so the saved bot and the unchanged field go with the edit.
    const liveBot =
      current.bot && editNeedsBot(current, agentEdit)
        ? await findBot(client, current.bot.botId)
        : undefined
    const bot = editedBotTarget(current, botEdits, agentEdit, liveBot)
    // Owner fencing covers the source host; moves must fence the destination too.
    const destination = await resolveAutomationDestination(client, target)
    const result = await client.call('automation.update', {
      id,
      ...(expectedOwner ? { expectedOwner } : {}),
      ...(destination ? { destination } : {}),
      // A setup choice that relies on the current mode must not land after a switch to existing.
      ...(setupDecision && !updates.workspaceMode ? { expectedWorkspaceMode: 'new_per_run' } : {}),
      updates: {
        ...updates,
        ...(precheck !== undefined ? { precheck } : {}),
        ...(once ? { once } : {}),
        ...(bot ? { bot } : {})
      },
      ...callerChat()
    })
    const saved = result.result.automation
    const showsNextRun = saved.once !== undefined || hasAutomationSchedule(saved)
    // The host names a paused bot only for an automation that is on, so ask again after turning it on.
    const shown =
      !json && !liveBot && saved.bot && saved.enabled && !current.enabled && showsNextRun
        ? await resolveAutomationMutationState(client, id).catch(() => before)
        : before
    const botPaused = liveBot?.paused ?? shown.pausedBotAutomationIds?.includes(saved.id) ?? false
    printSavedAutomation(result, json, on, botPaused, current)
    const pinned = saved.bot?.agentSetup
    // Only a setup taken from the bot's current agent is a pin; another agent was asked for.
    if (liveBot && pinned?.agent === liveBot.agent && !json) {
      writeStdoutLine(
        `Pinned to ${liveBot.name}'s current agent (${pinned.agent}): this automation keeps it when ${liveBot.name} switches agents; --agent bot follows ${liveBot.name} again.`
      )
    }
  },
  'automations remove': async ({ flags, client, json }) => {
    const id = getRequiredStringFlag(flags, 'id')
    const { owner: expectedOwner } = await resolveAutomationMutationState(client, id)
    const result = await client.call('automation.delete', {
      id,
      ...(expectedOwner ? { expectedOwner } : {})
    })
    printResult(result, json, formatAutomationRemoved)
  },
  'automations run': async ({ flags, client, json }) => {
    const id = getRequiredStringFlag(flags, 'id')
    const { owner: expectedOwner } = await resolveAutomationMutationState(client, id)
    const result = await client.call('automation.runNow', {
      id,
      ...(expectedOwner ? { expectedOwner } : {}),
      ...(client.isRemote ? {} : callerChat())
    })
    const environment = getOptionalStringFlag(flags, 'environment') ?? process.env.ORCA_ENVIRONMENT
    const preserveConnectionSettings = Boolean(
      (client.isRemote && !environment) || process.env.ORCA_USER_DATA_PATH
    )
    printResult(
      { ...result, result: { ...result.result, runId: result.result.run.id } },
      json,
      (value) => formatAutomationRun(value, { environment, preserveConnectionSettings })
    )
  },
  'automations runs': async ({ flags, client, json }) => {
    const automationId = getPresentStringFlag(flags, 'id')
    const limit = getOptionalPositiveIntegerValueFlag(flags, 'limit')
    const cursor = getPresentStringFlag(flags, 'cursor')
    if (limit === undefined && cursor === undefined) {
      printResult(
        await readAllAutomationRuns(automationRunsRpc(client), automationId),
        json,
        formatAutomationRuns
      )
      return
    }
    const page = await readAutomationRunsPage(automationRunsRpc(client), {
      automationId,
      limit: limit ?? AUTOMATION_RUNS_PAGE_SIZE,
      cursor
    })
    printResult(
      { ...page, result: { runs: page.result.runs, nextCursor: page.result.nextCursor ?? null } },
      json,
      (value) => formatAutomationRunsPage(value, { automationId, limit })
    )
  }
}
