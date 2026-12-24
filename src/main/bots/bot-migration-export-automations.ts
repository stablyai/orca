// Automation and connector export helpers for Orca-to-Orca bot migration.
import type { Automation } from '../../shared/automations/automation-definition'
import { botResultsPlace } from '../../shared/automation-bot-target'
import { isConnectorTrigger } from '../../shared/automation-event-triggers'
import { isGoogleTrigger } from '../../shared/automation-google-triggers'
import {
  botDiscordServers,
  botLinearWorkspaces,
  botSlackApps,
  type Bot
} from '../../shared/bot-types'
import type {
  BotMigrationAutomation,
  BotMigrationResultsTarget,
  BotMigrationSecretRequirement,
  BotMigrationWarning
} from '../../shared/bots/bot-migration-bundle'
import { redactBotText } from '../../shared/bots/bot-text-scan'
import { addSecretRequirement } from './bot-migration-export-files'

function exportResultsTarget(
  resultsTo: NonNullable<Automation['bot']>['resultsTo']
): BotMigrationResultsTarget {
  if (typeof resultsTo === 'string') {
    return resultsTo
  }
  return 'channel' in resultsTo
    ? { kind: 'slack', label: botResultsPlace(resultsTo) }
    : { kind: 'linear', label: botResultsPlace(resultsTo) }
}

export function exportMigrationAutomations(
  bot: Bot,
  automations: readonly Automation[],
  secretsRequired: BotMigrationSecretRequirement[],
  warnings: BotMigrationWarning[]
): {
  exported: BotMigrationAutomation[]
  automationIdToBundleId: Map<string, { bundleId: string; portable: boolean }>
} {
  const exported: BotMigrationAutomation[] = []
  const automationIdToBundleId = new Map<string, { bundleId: string; portable: boolean }>()
  for (const automation of automations) {
    if (automation.bot?.botId !== bot.id) {
      continue
    }
    if (automation.once) {
      warnings.push({
        kind: 'automation',
        name: automation.name,
        reason: 'one-shot wait automation is host-bound and was not exported'
      })
      continue
    }
    const bundleId = `a${exported.length + 1}`
    const nonPortableReasons: string[] = []
    const eventTriggers: { source: string; event: string }[] = []

    for (const trigger of automation.on ?? []) {
      if (isConnectorTrigger(trigger) || isGoogleTrigger(trigger)) {
        eventTriggers.push({ source: trigger.source, event: trigger.event })
        nonPortableReasons.push(
          `event trigger (${trigger.source}:${trigger.event}) requires connector setup on target`
        )
      } else {
        eventTriggers.push({ source: 'webhook', event: 'call' })
        nonPortableReasons.push('webhook trigger is bound to the source host')
      }
    }
    if (automation.projectId || automation.runContext?.repoId || automation.workspaceId) {
      nonPortableReasons.push('bound to a local repository or workspace')
    }
    if (automation.executionTargetType === 'ssh') {
      nonPortableReasons.push('bound to an SSH execution target')
    }
    if (automation.bot?.runsIn === 'chat' && automation.bot.chat?.sessionId) {
      nonPortableReasons.push('pinned to a specific source chat')
    }

    const promptRedacted = redactBotText(automation.prompt)
    if (promptRedacted.leftOut > 0) {
      addSecretRequirement(secretsRequired, {
        scope: 'file',
        target: `automation:${automation.name}`,
        names: [
          `${promptRedacted.leftOut} redacted secret line${promptRedacted.leftOut === 1 ? '' : 's'}`
        ],
        note: 'Lines looking like secrets were redacted from automation prompt'
      })
    }

    let precheck: BotMigrationAutomation['precheck'] = automation.precheck
    if (precheck) {
      const precheckRedacted = redactBotText(precheck.command)
      if (precheckRedacted.leftOut > 0) {
        addSecretRequirement(secretsRequired, {
          scope: 'file',
          target: `automation:${automation.name}:precheck`,
          names: [
            `${precheckRedacted.leftOut} redacted secret line${precheckRedacted.leftOut === 1 ? '' : 's'}`
          ]
        })
      }
      precheck = { ...precheck, command: precheckRedacted.text }
    }

    let safeExtraAgentArgs: string | undefined
    if (automation.extraAgentArgs) {
      const argsRedacted = redactBotText(automation.extraAgentArgs)
      if (argsRedacted.leftOut > 0) {
        addSecretRequirement(secretsRequired, {
          scope: 'file',
          target: `automation:${automation.name}:extraAgentArgs`,
          names: [
            `${argsRedacted.leftOut} redacted secret argument${argsRedacted.leftOut === 1 ? '' : 's'}`
          ],
          note: 'Secret-looking values were redacted from extraAgentArgs'
        })
      }
      safeExtraAgentArgs = argsRedacted.text
    }

    const portable = nonPortableReasons.length === 0
    automationIdToBundleId.set(automation.id, { bundleId, portable })
    exported.push({
      bundleId,
      name: automation.name,
      prompt: promptRedacted.text,
      rrule: automation.rrule,
      timezone: automation.timezone,
      ...(automation.timezoneExplicit ? { timezoneExplicit: true } : {}),
      enabled: automation.enabled,
      runsIn: automation.bot?.runsIn ?? 'new',
      resultsTo: exportResultsTarget(automation.bot?.resultsTo ?? 'chat'),
      ...(automation.bot?.letBotReact !== undefined
        ? { letBotReact: automation.bot.letBotReact }
        : {}),
      ...(precheck !== undefined ? { precheck } : {}),
      ...(safeExtraAgentArgs ? { extraAgentArgs: safeExtraAgentArgs } : {}),
      ...(automation.missedRunGraceMinutes !== undefined
        ? { missedRunGraceMinutes: automation.missedRunGraceMinutes }
        : {}),
      portable,
      nonPortableReasons,
      ...(eventTriggers.length > 0 ? { eventTriggers } : {})
    })
  }
  return { exported, automationIdToBundleId }
}

export function recordConnectorRequirements(
  bot: Bot,
  secretsRequired: BotMigrationSecretRequirement[]
): void {
  const slack = botSlackApps(bot)
  if (slack.length > 0) {
    addSecretRequirement(secretsRequired, {
      scope: 'connector',
      target: 'slack',
      names: slack.map((_, index) => `Slack workspace ${index + 1}`),
      note: 'Reconnect Slack on the target Orca; host-bound connector account refs are not exported'
    })
  }
  const linear = botLinearWorkspaces(bot)
  if (linear.length > 0) {
    addSecretRequirement(secretsRequired, {
      scope: 'connector',
      target: 'linear',
      names: linear.map((ws) => ws.workspaceName || 'Linear workspace'),
      note: 'Reconnect Linear on the target Orca'
    })
  }
  if (bot.github !== null) {
    addSecretRequirement(secretsRequired, {
      scope: 'connector',
      target: 'github',
      names: ['GitHub connector'],
      note: 'Reconnect GitHub on the target Orca'
    })
  }
  const discord = botDiscordServers(bot)
  if (discord.length > 0) {
    addSecretRequirement(secretsRequired, {
      scope: 'connector',
      target: 'discord',
      names: discord.map((server) => server.guildName || 'Discord server'),
      note: 'Reconnect Discord on the target Orca'
    })
  }
  if (bot.google === true) {
    addSecretRequirement(secretsRequired, {
      scope: 'connector',
      target: 'google',
      names: ['Google connector'],
      note: 'Reconnect Google on the target Orca'
    })
  }
}
