// Open-item replay helper for Orca-to-Orca bot import.
import type { Bot, BotAgent } from '../../shared/bot-types'
import { migrationItemCommentChunks } from './bot-migration-item-comments'
import type {
  BotMigrationAutomation,
  BotMigrationImportReport,
  BotMigrationItem,
  BotMigrationSkippedEntry
} from '../../shared/bots/bot-migration-bundle'
import type { BotItemLinkInput } from './bot-items-input'
import { resolveTargetResultsTo } from './bot-migration-dry-run'
import type {
  BotMigrationCreateAutomationInput,
  BotMigrationImportItemsStore
} from './bot-migration-import'

export async function importMigrationAutomations(input: {
  bot: Bot
  agent: BotAgent
  automations: readonly BotMigrationAutomation[]
  enableAutomations: boolean
  canDeliverToOwner?: boolean
  createAutomation: (payload: BotMigrationCreateAutomationInput) => Promise<{ id: string }>
  skipped: BotMigrationSkippedEntry[]
}): Promise<{
  migratedAutomations: BotMigrationImportReport['migrated']['automations']
  bundleAutomationToTargetId: Map<string, string>
}> {
  const bundleAutomationToTargetId = new Map<string, string>()
  const migratedAutomations: BotMigrationImportReport['migrated']['automations'] = []
  for (const automation of input.automations) {
    if (!automation.portable) {
      input.skipped.push({
        kind: 'automation',
        name: automation.name,
        reason: automation.nonPortableReasons.join('; ') || 'non-portable automation'
      })
      continue
    }
    const { resultsTo, remappedToChat } = resolveTargetResultsTo(
      automation,
      input.skipped,
      input.canDeliverToOwner
    )
    const enabled = input.enableAutomations ? automation.enabled : false
    const created = await input.createAutomation({
      name: automation.name,
      prompt: automation.prompt,
      agentId: input.agent,
      bot: {
        botId: input.bot.id,
        runsIn: automation.runsIn,
        resultsTo,
        ...(automation.letBotReact !== undefined ? { letBotReact: automation.letBotReact } : {})
      },
      rrule: automation.rrule,
      dtstart: Date.now(),
      timezone: automation.timezone,
      ...(automation.timezoneExplicit ? { timezoneExplicit: true } : {}),
      enabled,
      ...(automation.precheck !== undefined ? { precheck: automation.precheck } : {}),
      ...(automation.extraAgentArgs ? { extraAgentArgs: automation.extraAgentArgs } : {}),
      ...(automation.missedRunGraceMinutes !== undefined
        ? { missedRunGraceMinutes: automation.missedRunGraceMinutes }
        : {})
    })
    bundleAutomationToTargetId.set(automation.bundleId, created.id)
    migratedAutomations.push({
      bundleId: automation.bundleId,
      id: created.id,
      name: automation.name,
      enabled,
      ...(remappedToChat ? { resultsRemappedToChat: true } : {})
    })
  }
  return { migratedAutomations, bundleAutomationToTargetId }
}

export async function importMigrationOpenItems(input: {
  bot: Bot
  items: readonly BotMigrationItem[]
  itemsStore: BotMigrationImportItemsStore
  homeChatId?: (bot: Bot) => string | Promise<string>
  bundleAutomationToTargetId: ReadonlyMap<string, string>
  skipped: BotMigrationSkippedEntry[]
}): Promise<BotMigrationImportReport['migrated']['items']> {
  const { bot, items, itemsStore, bundleAutomationToTargetId, skipped } = input
  const migratedItems: BotMigrationImportReport['migrated']['items'] = []
  const chatId = input.homeChatId ? await input.homeChatId(bot) : `bot-home:${bot.id}`
  const actor = { kind: 'bot' as const, botId: bot.id, chatId }

  for (const item of items) {
    for (const dropped of item.droppedLinks) {
      skipped.push({
        kind: 'item-link',
        name: `item #${item.sourceNumber} (${dropped.kind})`,
        reason: dropped.reason
      })
    }
    const links: BotItemLinkInput[] = []
    let remappedAutomationLinks = 0
    for (const link of item.links) {
      if (link.kind === 'automation') {
        const targetId = bundleAutomationToTargetId.get(link.bundleAutomationId)
        if (targetId) {
          links.push({ kind: 'automation', ref: targetId })
          remappedAutomationLinks += 1
        } else {
          skipped.push({
            kind: 'item-link',
            name: `item #${item.sourceNumber} (automation:${link.bundleAutomationId})`,
            reason: 'referenced automation was not carried over'
          })
        }
      } else {
        links.push(link)
      }
    }
    const added = await itemsStore.add(
      {
        ownerBotId: bot.id,
        chatId,
        source: { kind: 'home', title: null },
        title: item.title,
        ...(item.description !== undefined ? { description: item.description } : {}),
        ...(item.doneMeans !== undefined ? { doneMeans: item.doneMeans } : {}),
        status: item.status === 'working' ? 'working' : 'planned',
        links
      },
      actor
    )
    let replayedComments = 0
    for (const comment of item.comments) {
      for (const chunk of migrationItemCommentChunks(comment)) {
        await itemsStore.comment(added.uid, chunk, actor, [], comment.createdAt)
        replayedComments += 1
      }
    }
    if (item.status === 'waiting') {
      await itemsStore.set(
        added.uid,
        { status: 'waiting', note: item.waitNote ?? 'Migrated waiting item' },
        actor
      )
    } else if (item.status === 'needs_you') {
      await itemsStore.set(
        added.uid,
        { status: 'needs_you', comment: 'Migrated item awaiting owner input.' },
        actor
      )
    }
    const stored = await itemsStore.get(added.uid)
    migratedItems.push({
      bundleId: item.bundleId,
      sourceNumber: item.sourceNumber,
      targetNumber: stored?.number ?? null,
      title: item.title,
      comments: replayedComments,
      remappedAutomationLinks
    })
  }

  return migratedItems
}
