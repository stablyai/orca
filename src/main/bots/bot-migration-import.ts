// Host-side Orca-to-Orca bot import: recreates a bot on the target Orca from a migration bundle,
// regenerating Orca-owned files, remapping references, and returning a structured import report.
import { access, chmod, mkdir, realpath, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { AutomationBotResultsTo } from '../../shared/automation-bot-target'
import type { BotToolServer } from '../../shared/bot-tools'
import type { Bot, BotAgent } from '../../shared/bot-types'
import {
  BOT_MIGRATION_ORCA_OWNED_FILES,
  BotMigrationBundleV1Schema,
  isAllowedMigrationFilePath,
  sanitizeMigrationToolUrl,
  type BotMigrationImportReport,
  type BotMigrationSkippedEntry
} from '../../shared/bots/bot-migration-bundle'
import type { BotController } from './bot-controller'
import { botHomeFolder } from './bot-home'
import type { BotItemsStore } from './bot-items-store'
import { isTargetContained } from './bot-migration-file-safety'
import { buildMigrationDryRunReport } from './bot-migration-dry-run'
import {
  applyOrRecordBotMigrationHandoff,
  readBotMigrationState
} from './bot-migration-handoff-import'
import { importMigrationAutomations, importMigrationOpenItems } from './bot-migration-import-items'
import { changeBotToolServers } from './bot-tools-file'

type MaybePromise<T> = T | Promise<T>

export type BotMigrationImportItemsStore = {
  add: (
    input: Parameters<BotItemsStore['add']>[0],
    actor: Parameters<BotItemsStore['add']>[1]
  ) => MaybePromise<ReturnType<BotItemsStore['add']>>
  set: (
    uid: Parameters<BotItemsStore['set']>[0],
    changes: Parameters<BotItemsStore['set']>[1],
    actor: Parameters<BotItemsStore['set']>[2]
  ) => MaybePromise<ReturnType<BotItemsStore['set']>>
  comment: (
    uid: Parameters<BotItemsStore['comment']>[0],
    commentText: Parameters<BotItemsStore['comment']>[1],
    actor: Parameters<BotItemsStore['comment']>[2],
    images?: Parameters<BotItemsStore['comment']>[3],
    now?: Parameters<BotItemsStore['comment']>[4]
  ) => MaybePromise<ReturnType<BotItemsStore['comment']>>
  get: (uid: Parameters<BotItemsStore['get']>[0]) => MaybePromise<ReturnType<BotItemsStore['get']>>
}

export type BotMigrationCreateAutomationInput = {
  name: string
  prompt: string
  agentId: BotAgent
  bot: {
    botId: string
    runsIn: 'new' | 'chat'
    resultsTo: AutomationBotResultsTo
    letBotReact?: boolean
  }
  rrule: string
  dtstart: number
  timezone: string
  timezoneExplicit?: boolean
  enabled: boolean
  precheck?: { command: string; timeoutSeconds: number } | null
  extraAgentArgs?: string
  missedRunGraceMinutes?: number
}

export type BotMigrationImportDeps = {
  bots: Pick<BotController, 'create' | 'delete' | 'setAvatarImage'> &
    Partial<Pick<BotController, 'list' | 'update' | 'endFirstRun'>>
  botsRoot: () => string
  createAutomation: (input: BotMigrationCreateAutomationInput) => Promise<{ id: string }>
  itemsStore?: BotMigrationImportItemsStore | null
  homeChatId?: (bot: Bot) => string | Promise<string>
  canDeliverToOwner?: boolean
  hasHandoffBeenPosted?: (bot: Bot, message: string) => Promise<boolean>
  postHandoffToHomeChat?: (bot: Bot, message: string) => Promise<void>
}

export type BotMigrationImportOptions = {
  name?: string
  agent?: BotAgent
  enableAutomations?: boolean
  dryRun?: boolean
  noHandoff?: boolean
}

async function findReimportTargetBot(
  deps: BotMigrationImportDeps,
  name: string,
  bundleExportedAt: string,
  sourceBotName: string
): Promise<Bot | null> {
  const existing = deps.bots
    .list?.()
    .find((entry) => entry.name.toLowerCase() === name.toLowerCase())
  if (!existing) {
    return null
  }
  const state = await readBotMigrationState(botHomeFolder(existing, deps.botsRoot()))
  if (
    state &&
    state.bundleExportedAt === bundleExportedAt &&
    state.sourceBotName === sourceBotName
  ) {
    return existing
  }
  return null
}

/** Recreates a bot on the target Orca from a validated migration bundle. */
export async function importBotMigrationBundle(
  deps: BotMigrationImportDeps,
  rawBundle: unknown,
  options: BotMigrationImportOptions = {}
): Promise<BotMigrationImportReport> {
  const bundle = BotMigrationBundleV1Schema.parse(rawBundle)
  const name = (options.name ?? bundle.bot.name).trim()
  const agent = options.agent ?? bundle.bot.agent
  const enableAutomations = options.enableAutomations === true
  const noHandoff = options.noHandoff === true

  if (options.dryRun) {
    return buildMigrationDryRunReport(bundle, name, agent, enableAutomations, noHandoff)
  }

  const skipped: BotMigrationSkippedEntry[] = []
  const existingTarget = await findReimportTargetBot(deps, name, bundle.exportedAt, bundle.bot.name)
  const reimported = existingTarget !== null
  const bot =
    existingTarget ??
    (await deps.bots.create({
      name,
      agent,
      ...(bundle.bot.avatar ? { avatar: bundle.bot.avatar } : {}),
      ...(bundle.bot.avatarColor ? { avatarColor: bundle.bot.avatarColor } : {}),
      ...(bundle.bot.avatarOutfit ? { avatarOutfit: bundle.bot.avatarOutfit } : {})
    }))

  try {
    const home = botHomeFolder(bot, deps.botsRoot())
    let writtenFiles = 0
    let memoryFiles = 0
    const skillSet = new Set<string>()

    const homeReal = await realpath(home).catch(() => home)
    for (const file of bundle.files) {
      if (!isAllowedMigrationFilePath(file.path)) {
        skipped.push({
          kind: 'file',
          name: file.path,
          reason: BOT_MIGRATION_ORCA_OWNED_FILES.has(file.path)
            ? 'Orca-managed file regenerated by target'
            : 'path outside allowed migration directories'
        })
        continue
      }
      const targetPath = join(home, ...file.path.split('/'))
      if (!(await isTargetContained(homeReal, targetPath))) {
        skipped.push({
          kind: 'file',
          name: file.path,
          reason: 'target path resolves through a symlink outside the bot home'
        })
        continue
      }
      // On idempotent re-import, preserve an existing MEMORY.md so target-side notes and the
      // migration pointer line are not overwritten.
      if (reimported && file.path === 'MEMORY.md') {
        if (
          await access(targetPath).then(
            () => true,
            () => false
          )
        ) {
          writtenFiles += 1
          memoryFiles += 1
          continue
        }
      }
      await mkdir(dirname(targetPath), { recursive: true })
      await (file.encoding === 'base64'
        ? writeFile(targetPath, Buffer.from(file.content, 'base64'))
        : writeFile(targetPath, file.content, 'utf8'))
      if (file.executable && process.platform !== 'win32') {
        await chmod(targetPath, 0o755)
      }
      writtenFiles += 1
      if (file.path === 'MEMORY.md' || file.path.startsWith('memory/')) {
        memoryFiles += 1
      }
      if (file.path.startsWith('skills/')) {
        const skillName = file.path.split('/')[1]
        if (skillName) {
          skillSet.add(skillName)
        }
      }
    }

    let avatarKind: BotMigrationImportReport['migrated']['avatar'] = bundle.bot.avatar?.startsWith(
      'mascot:'
    )
      ? 'mascot'
      : bundle.bot.avatar
        ? 'emoji'
        : undefined
    if (bundle.bot.avatarImageBase64) {
      await deps.bots.setAvatarImage(bot.id, Buffer.from(bundle.bot.avatarImageBase64, 'base64'))
      avatarKind = 'upload'
    }

    let migratedLookAround: BotMigrationImportReport['migrated']['lookAround']
    if (bundle.bot.lookAround) {
      await deps.bots.update?.(bot.id, {
        lookAround: { ...bundle.bot.lookAround, on: false }
      })
      const { every, weekdaysOnly } = bundle.bot.lookAround
      migratedLookAround = { imported: true, paused: true, every, weekdaysOnly }
    }

    const migratedTools: string[] = []
    if (bundle.tools.length > 0) {
      const servers: BotToolServer[] = bundle.tools.map((tool) => {
        if (tool.kind === 'http') {
          const { url } = sanitizeMigrationToolUrl(tool.url)
          return { name: tool.name, url, ...(tool.transport ? { transport: tool.transport } : {}) }
        }
        return { name: tool.name, command: tool.command, args: [...tool.args] }
      })
      await changeBotToolServers(home, () => servers)
      migratedTools.push(...servers.map((server) => server.name))
    }

    const migratedAutomationsResult = reimported
      ? {
          migratedAutomations: [] as BotMigrationImportReport['migrated']['automations'],
          bundleAutomationToTargetId: new Map<string, string>()
        }
      : await importMigrationAutomations({
          bot,
          agent,
          automations: bundle.automations,
          enableAutomations,
          canDeliverToOwner: deps.canDeliverToOwner,
          createAutomation: deps.createAutomation,
          skipped
        })
    const { migratedAutomations, bundleAutomationToTargetId } = migratedAutomationsResult

    const migratedItems =
      !reimported && deps.itemsStore && bundle.openItems.length > 0
        ? await importMigrationOpenItems({
            bot,
            items: bundle.openItems,
            itemsStore: deps.itemsStore,
            homeChatId: deps.homeChatId,
            bundleAutomationToTargetId,
            skipped
          })
        : []

    if (deps.bots.endFirstRun) {
      await deps.bots.endFirstRun(bot.id)
    }

    const handoffReport = await applyOrRecordBotMigrationHandoff({
      bot,
      home,
      bundle,
      noHandoff,
      hasHandoffBeenPosted: deps.hasHandoffBeenPosted,
      postHandoffToHomeChat: deps.postHandoffToHomeChat
    })

    for (const secret of bundle.secretsRequired) {
      if (secret.scope === 'connector') {
        skipped.push({
          kind: 'connector',
          name: `${secret.target} (${secret.names.join(', ')})`,
          reason: secret.note ?? 'connector account binding must be reconnected on target'
        })
      }
    }

    return {
      dryRun: false,
      ...(reimported ? { reimported: true } : {}),
      bot: { id: bot.id, name: bot.name, agent: bot.agent, folder: bot.folder },
      migrated: {
        files: writtenFiles,
        skills: [...skillSet].sort(),
        memoryFiles,
        tools: migratedTools,
        ...(avatarKind ? { avatar: avatarKind } : {}),
        ...(migratedLookAround ? { lookAround: migratedLookAround } : {}),
        ...(handoffReport ? { handoff: handoffReport } : {}),
        automations: migratedAutomations,
        items: migratedItems
      },
      skipped,
      secretsRequired: bundle.secretsRequired,
      warnings: bundle.exportWarnings
    }
  } catch (error) {
    if (!reimported) {
      await deps.bots.delete({ botId: bot.id, deleteFolder: true }).catch((cleanup: unknown) => {
        const why = (value: unknown) => (value instanceof Error ? value.message : String(value))
        throw new Error(
          `${why(error)} Orca couldn't remove the partly imported bot "${bot.name}" (${why(cleanup)}).`,
          { cause: error }
        )
      })
    }
    throw error
  }
}
