// Host-side Orca-to-Orca bot export: packages a bot's files, custom skills (with scripts),
// MCP tools config, automations, and open items (with comments) into a secret-free bundle.
import { readFile, realpath } from 'node:fs/promises'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { Automation } from '../../shared/automations/automation-definition'
import {
  BOT_AVATAR_FILE,
  isBotAvatarImage,
  isUploadAvatar,
  parseBotAvatar
} from '../../shared/bot-avatar'
import { soulDescription } from '../../shared/bot-soul'
import type { Bot } from '../../shared/bot-types'
import {
  BOT_MIGRATION_BUNDLE_KIND,
  BOT_MIGRATION_SCHEMA_VERSION,
  BotMigrationBundleV1Schema,
  type BotMigrationBundleV1,
  type BotMigrationFile,
  type BotMigrationHandoff,
  type BotMigrationLookAround,
  type BotMigrationSecretRequirement,
  type BotMigrationWarning
} from '../../shared/bots/bot-migration-bundle'
import {
  redactMigrationText,
  rewriteLocalPaths,
  type LocalPathRewriteOptions
} from '../../shared/bots/bot-migration-sanitize'
import { botHomeFolder } from './bot-home'
import {
  exportMigrationAutomations,
  recordConnectorRequirements
} from './bot-migration-export-automations'
import {
  addSecretRequirement,
  isWithinHome,
  readSingleHomeFile,
  walkHomeSubtree,
  type ExportFileBudget
} from './bot-migration-export-files'
import {
  exportMigrationOpenItems,
  type BotMigrationExportItemsStore
} from './bot-migration-export-items'
import { exportMigrationTools } from './bot-migration-export-tools'
import {
  buildMigrationHandoffSummary,
  formatHomeChatTranscript,
  type ActiveChatBrief
} from './bot-migration-transcript'
import { stripPngMetadata } from './sharing/png-metadata-strip'

export type { BotMigrationExportItemsStore }

export type BotMigrationExportInput = {
  bot: Bot
  home?: string
  automations: readonly Automation[]
  itemsStore?: BotMigrationExportItemsStore | null
  homeChatItems?: readonly AgentJournalRenderItem[] | null
  homeChatTruncated?: boolean
  activeChats?: readonly ActiveChatBrief[]
  maxFileBytes?: number
  sourceHost?: string
  sourcePlatform?: string
  homeDir?: string
  worktreeRoots?: readonly string[]
  exportedAt?: string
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

function exportLookAroundConfig(
  bot: Bot,
  pathOptions: LocalPathRewriteOptions,
  secretsRequired: BotMigrationSecretRequirement[]
): BotMigrationLookAround | undefined {
  if (!bot.lookAround) {
    return undefined
  }
  const pathClean = rewriteLocalPaths(bot.lookAround.focus, pathOptions)
  const secretClean = redactMigrationText(pathClean.text)
  if (secretClean.redactedCount > 0) {
    addSecretRequirement(secretsRequired, {
      scope: 'file',
      target: 'look-around:focus',
      names: [
        `${secretClean.redactedCount} redacted secret${secretClean.redactedCount === 1 ? '' : 's'}`
      ],
      note: 'Secret-like text was redacted from Look Around focus'
    })
  }
  return {
    on: bot.lookAround.on,
    every: bot.lookAround.every,
    weekdaysOnly: bot.lookAround.weekdaysOnly,
    focus: secretClean.text.slice(0, 500)
  }
}

/** Packages an Orca bot into a secret-free, host-independent migration bundle. */
export async function exportBotMigrationBundle(
  input: BotMigrationExportInput
): Promise<BotMigrationBundleV1> {
  const homeReal = await realpath(input.home ?? botHomeFolder(input.bot))
  const exportedAt = input.exportedAt ?? new Date().toISOString()
  const sourceHost = input.sourceHost ?? hostname()
  const sourcePlatform = input.sourcePlatform ?? process.platform
  const files: BotMigrationFile[] = []
  const secretsRequired: BotMigrationSecretRequirement[] = []
  const warnings: BotMigrationWarning[] = []
  const budget: ExportFileBudget = {
    totalBytes: 0,
    ...(input.maxFileBytes !== undefined ? { maxFileBytes: input.maxFileBytes } : {})
  }
  const pathOptions: LocalPathRewriteOptions = {
    homeDir: input.homeDir ?? homedir(),
    botHomeDir: homeReal,
    ...(input.worktreeRoots ? { worktreeRoots: input.worktreeRoots } : {})
  }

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
  const { exported: automations, automationIdToBundleId } = exportMigrationAutomations(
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

  const lookAround = exportLookAroundConfig(input.bot, pathOptions, secretsRequired)
  const transcript = formatHomeChatTranscript({
    botName: input.bot.name,
    items: input.homeChatItems ?? [],
    pathOptions,
    exportedAt,
    ...(input.homeChatTruncated ? { truncated: true } : {})
  })
  const summary = buildMigrationHandoffSummary({
    botName: input.bot.name,
    agent: input.bot.agent,
    exportedAt,
    sourceHost,
    sourcePlatform,
    transcript,
    openItems,
    activeChats: input.activeChats,
    automations,
    lookAround: lookAround ?? null,
    tools,
    secretsRequired,
    warnings,
    pathOptions
  })
  const handoff: BotMigrationHandoff = {
    ...(transcript.markdown ? { homeChatTranscript: transcript.markdown } : {}),
    summary,
    messageCount: transcript.messageCount,
    sourceHost,
    sourcePlatform,
    rewrittenPathCount: transcript.rewrittenPathCount,
    redactedSecretCount: transcript.redactedSecretCount
  }

  const parsedAvatar = parseBotAvatar(input.bot.avatar)
  const avatarImageBase64 = await readAvatarImageBase64(input.bot, homeReal)
  const purpose = soulText ? (soulDescription(soulText)?.slice(0, 500) ?? undefined) : undefined

  const boundedSecrets =
    secretsRequired.length > 200
      ? [
          ...secretsRequired.slice(0, 199),
          {
            scope: 'file' as const,
            target: 'overflow',
            names: [`${secretsRequired.length - 199} more secret requirement(s) omitted`]
          }
        ]
      : secretsRequired
  const boundedWarnings =
    warnings.length > 500
      ? [
          ...warnings.slice(0, 499),
          {
            kind: 'overflow',
            name: 'export-warnings',
            reason: `${warnings.length - 499} additional warning(s) omitted`
          }
        ]
      : warnings

  return BotMigrationBundleV1Schema.parse({
    schemaVersion: BOT_MIGRATION_SCHEMA_VERSION,
    kind: BOT_MIGRATION_BUNDLE_KIND,
    exportedAt,
    bot: {
      name: input.bot.name,
      agent: input.bot.agent,
      ...((parsedAvatar?.kind === 'mascot' || parsedAvatar?.kind === 'emoji') && input.bot.avatar
        ? { avatar: input.bot.avatar }
        : {}),
      ...(input.bot.avatarColor ? { avatarColor: input.bot.avatarColor } : {}),
      ...(input.bot.avatarOutfit ? { avatarOutfit: input.bot.avatarOutfit } : {}),
      ...(avatarImageBase64 ? { avatarImageBase64 } : {}),
      ...(purpose ? { purpose } : {}),
      ...(lookAround ? { lookAround } : {})
    },
    files,
    tools,
    automations,
    openItems,
    handoff,
    secretsRequired: boundedSecrets,
    exportWarnings: boundedWarnings
  })
}
