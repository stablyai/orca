// Host-side Orca-to-Orca bot export: packages a bot's files, custom skills (with scripts),
// MCP tools config, automations, and open items (with comments) into a secret-free bundle.
import { readFile, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import type { Automation } from '../../shared/automations/automation-definition'
import { botResultsPlace } from '../../shared/automation-bot-target'
import { isConnectorTrigger } from '../../shared/automation-event-triggers'
import { isGoogleTrigger } from '../../shared/automation-google-triggers'
import {
  BOT_AVATAR_FILE,
  isBotAvatarImage,
  isUploadAvatar,
  parseBotAvatar
} from '../../shared/bot-avatar'
import { soulDescription } from '../../shared/bot-soul'
import {
  botDiscordServers,
  botLinearWorkspaces,
  botSlackApps,
  type Bot
} from '../../shared/bot-types'
import {
  BOT_MIGRATION_BUNDLE_KIND,
  BOT_MIGRATION_SCHEMA_VERSION,
  BotMigrationBundleV1Schema,
  type BotMigrationAutomation,
  type BotMigrationBundleV1,
  type BotMigrationFile,
  type BotMigrationResultsTarget,
  type BotMigrationSecretRequirement,
  type BotMigrationWarning
} from '../../shared/bots/bot-migration-bundle'
import { redactBotText } from '../../shared/bots/bot-text-scan'
import { botHomeFolder } from './bot-home'
import {
  addSecretRequirement,
  exportMigrationTools,
  isWithinHome,
  readSingleHomeFile,
  walkHomeSubtree
} from './bot-migration-export-files'
import {
  exportMigrationOpenItems,
  type BotMigrationExportItemsStore
} from './bot-migration-export-items'
import { stripPngMetadata } from './sharing/png-metadata-strip'

export type { BotMigrationExportItemsStore }

export type BotMigrationExportInput = {
  bot: Bot
  home?: string
  automations: readonly Automation[]
  itemsStore?: BotMigrationExportItemsStore | null
  exportedAt?: string
}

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

function exportAutomations(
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
      ...(automation.extraAgentArgs ? { extraAgentArgs: automation.extraAgentArgs } : {}),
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

function recordConnectorRequirements(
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

async function readAvatarImageBase64(bot: Bot, homeReal: string): Promise<string | undefined> {
  if (!isUploadAvatar(bot.avatar)) {
    return undefined
  }
  const resolved = await realpath(join(homeReal, BOT_AVATAR_FILE)).catch(() => null)
  if (!resolved || !isWithinHome(homeReal, resolved)) {
    return undefined
  }
  const png = await readFile(resolved).catch(() => null)
  const stripped = png && isBotAvatarImage(png) ? stripPngMetadata(png) : null
  return stripped ? stripped.toString('base64') : undefined
}

/** Packages an Orca bot into a secret-free, host-independent migration bundle. */
export async function exportBotMigrationBundle(
  input: BotMigrationExportInput
): Promise<BotMigrationBundleV1> {
  const homeReal = await realpath(input.home ?? botHomeFolder(input.bot))
  const files: BotMigrationFile[] = []
  const secretsRequired: BotMigrationSecretRequirement[] = []
  const warnings: BotMigrationWarning[] = []
  const budget = { totalBytes: 0 }

  const soulText = await readSingleHomeFile(
    homeReal,
    'SOUL.md',
    files,
    secretsRequired,
    warnings,
    budget
  )
  await readSingleHomeFile(homeReal, 'MEMORY.md', files, secretsRequired, warnings, budget)
  await walkHomeSubtree(homeReal, 'memory', files, secretsRequired, warnings, budget)
  await walkHomeSubtree(homeReal, 'skills', files, secretsRequired, warnings, budget)
  files.sort((left, right) => left.path.localeCompare(right.path, 'en-US'))

  const tools = await exportMigrationTools(homeReal, secretsRequired, warnings)
  const { exported: automations, automationIdToBundleId } = exportAutomations(
    input.bot,
    input.automations,
    secretsRequired,
    warnings
  )
  const openItems = await exportMigrationOpenItems(
    input.bot,
    input.itemsStore,
    automationIdToBundleId,
    secretsRequired,
    warnings
  )
  recordConnectorRequirements(input.bot, secretsRequired)

  if (input.bot.skillProjects?.length) {
    warnings.push({
      kind: 'skill-projects',
      name: `${input.bot.skillProjects.length} linked project(s)`,
      reason: 'host-specific linked skill projects are not carried over'
    })
  }

  const parsedAvatar = parseBotAvatar(input.bot.avatar)
  const avatarImageBase64 = await readAvatarImageBase64(input.bot, homeReal)
  const purpose = soulText ? (soulDescription(soulText)?.slice(0, 500) ?? undefined) : undefined

  return BotMigrationBundleV1Schema.parse({
    schemaVersion: BOT_MIGRATION_SCHEMA_VERSION,
    kind: BOT_MIGRATION_BUNDLE_KIND,
    exportedAt: input.exportedAt ?? new Date().toISOString(),
    bot: {
      name: input.bot.name,
      agent: input.bot.agent,
      ...(parsedAvatar?.kind === 'mascot' && input.bot.avatar ? { avatar: input.bot.avatar } : {}),
      ...(input.bot.avatarColor ? { avatarColor: input.bot.avatarColor } : {}),
      ...(input.bot.avatarOutfit ? { avatarOutfit: input.bot.avatarOutfit } : {}),
      ...(avatarImageBase64 ? { avatarImageBase64 } : {}),
      ...(purpose ? { purpose } : {})
    },
    files,
    tools,
    automations,
    openItems,
    secretsRequired,
    exportWarnings: warnings
  })
}
