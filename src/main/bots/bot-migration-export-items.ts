// Open-item export helper for Orca-to-Orca bot migration: carries open items, comments, and
// portable links (remapping automation links to bundle IDs and dropping host-bound refs).
import { isAbsolute } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import { BOT_ITEM_OPEN_STATUSES } from '../../shared/bots/bot-items'
import {
  BOT_MIGRATION_ORCA_OWNED_FILES,
  type BotMigrationItem,
  type BotMigrationItemComment,
  type BotMigrationItemLink,
  type BotMigrationSecretRequirement,
  type BotMigrationWarning
} from '../../shared/bots/bot-migration-bundle'
import { redactBotText, scanBotText } from '../../shared/bots/bot-text-scan'
import type { BotItemsStore } from './bot-items-store'
import { addSecretRequirement } from './bot-migration-export-files'

type MaybePromise<T> = T | Promise<T>

export type BotMigrationExportItemsStore = {
  list: (
    query: Parameters<BotItemsStore['list']>[0]
  ) => MaybePromise<ReturnType<BotItemsStore['list']>>
  links: (
    uid: Parameters<BotItemsStore['links']>[0]
  ) => MaybePromise<ReturnType<BotItemsStore['links']>>
  events: (
    uid: Parameters<BotItemsStore['events']>[0],
    afterId: Parameters<BotItemsStore['events']>[1],
    limit: Parameters<BotItemsStore['events']>[2]
  ) => MaybePromise<ReturnType<BotItemsStore['events']>>
}

function isSafeRelativeItemFile(ref: string): boolean {
  if (
    !ref ||
    ref.startsWith('/') ||
    ref.startsWith('\\') ||
    ref.includes('\\') ||
    ref.includes('\0') ||
    isAbsolute(ref)
  ) {
    return false
  }
  const parts = ref.split('/')
  return (
    !parts.some((part) => part === '' || part === '.' || part === '..') &&
    !BOT_MIGRATION_ORCA_OWNED_FILES.has(ref)
  )
}

export async function exportMigrationOpenItems(
  bot: Bot,
  itemsStore: BotMigrationExportItemsStore | null | undefined,
  automationIdToBundleId: ReadonlyMap<string, { bundleId: string; portable: boolean }>,
  secretsRequired: BotMigrationSecretRequirement[],
  warnings: BotMigrationWarning[]
): Promise<BotMigrationItem[]> {
  if (!itemsStore) {
    return []
  }
  const listed = await itemsStore.list({
    botId: bot.id,
    statuses: BOT_ITEM_OPEN_STATUSES,
    order: 'asc',
    limit: 500
  })
  const totalOpen = listed.counts
    ? BOT_ITEM_OPEN_STATUSES.reduce((sum, status) => sum + (listed.counts?.[status] ?? 0), 0)
    : listed.items.length
  if (totalOpen > listed.items.length) {
    warnings.push({
      kind: 'item',
      name: 'open-items',
      reason: `omitted ${totalOpen - listed.items.length} open item(s) exceeding the 500-item export limit`
    })
  }
  const exported: BotMigrationItem[] = []
  for (const item of listed.items) {
    const bundleId = `i${exported.length + 1}`
    const rawLinks = await itemsStore.links(item.uid)
    const links: BotMigrationItemLink[] = []
    const droppedLinks: BotMigrationItem['droppedLinks'] = []

    for (const link of rawLinks) {
      if (link.kind === 'dispatch') {
        droppedLinks.push({
          kind: 'dispatch',
          ref: link.ref,
          reason: 'host-bound worker dispatch id'
        })
      } else if (link.kind === 'pr') {
        links.push({ kind: 'pr', ref: link.ref })
      } else if (link.kind === 'url') {
        let hasUrlCreds = false
        try {
          const parsed = new URL(link.ref)
          hasUrlCreds = Boolean(parsed.username || parsed.password)
        } catch {
          // Non-URL string; fall through to secret scanner.
        }
        if (hasUrlCreds || scanBotText(link.ref).some((flag) => flag.kind === 'secret')) {
          droppedLinks.push({
            kind: 'url',
            ref: '[redacted URL]',
            reason: hasUrlCreds
              ? 'URL contained embedded username/password credentials'
              : 'URL appeared to contain a secret'
          })
        } else {
          links.push({ kind: 'url', ref: link.ref })
        }
      } else if (link.kind === 'file') {
        if (isSafeRelativeItemFile(link.ref)) {
          links.push({ kind: 'file', ref: link.ref })
        } else {
          droppedLinks.push({
            kind: 'file',
            ref: link.ref,
            reason: 'host-specific file path outside bot home'
          })
        }
      } else if (link.kind === 'automation') {
        const mapped = automationIdToBundleId.get(link.ref)
        if (mapped && mapped.portable) {
          links.push({ kind: 'automation', bundleAutomationId: mapped.bundleId })
        } else {
          droppedLinks.push({
            kind: 'automation',
            ref: link.ref,
            reason: mapped
              ? 'linked automation is non-portable and could not be carried over'
              : 'linked automation is not part of this bot export'
          })
        }
      }
    }

    const MAX_ITEM_LINKS = 200
    const cappedLinks = links.slice(0, MAX_ITEM_LINKS)
    if (links.length > MAX_ITEM_LINKS) {
      warnings.push({
        kind: 'item-link',
        name: `item #${item.number}`,
        reason: `omitted ${links.length - MAX_ITEM_LINKS} link(s) exceeding the ${MAX_ITEM_LINKS}-link bundle limit`
      })
    }
    const cappedDroppedLinks = droppedLinks.slice(0, MAX_ITEM_LINKS)
    if (droppedLinks.length > MAX_ITEM_LINKS) {
      warnings.push({
        kind: 'item-link',
        name: `item #${item.number}`,
        reason: `omitted ${droppedLinks.length - MAX_ITEM_LINKS} dropped link(s) exceeding the ${MAX_ITEM_LINKS}-link bundle limit`
      })
    }

    const events: Awaited<ReturnType<BotMigrationExportItemsStore['events']>> = []
    let afterId = 0
    for (let page = 0; page < 10; page += 1) {
      const batch = await itemsStore.events(item.uid, afterId, 500)
      events.push(...batch)
      if (batch.length < 500) {
        break
      }
      const lastId = batch.at(-1)?.id
      if (lastId === undefined || lastId <= afterId) {
        break
      }
      afterId = lastId
    }
    const waitEv =
      item.status === 'waiting' && item.waitEvent !== null
        ? events.find((ev) => ev.id === item.waitEvent)
        : undefined
    const waitNote =
      typeof waitEv?.data.note === 'string'
        ? redactBotText(waitEv.data.note).text.slice(0, 200)
        : undefined

    const allComments: BotMigrationItemComment[] = []
    for (const ev of events) {
      if (ev.kind !== 'commented') {
        continue
      }
      const rawText = typeof ev.data.text === 'string' ? ev.data.text : ''
      if (!rawText.trim()) {
        warnings.push({
          kind: 'item-comment',
          name: `item #${item.number}`,
          reason: 'skipped attachment-only comment (local attachments are not carried over)'
        })
        continue
      }
      const redacted = redactBotText(rawText)
      if (redacted.leftOut > 0) {
        addSecretRequirement(secretsRequired, {
          scope: 'file',
          target: `item #${item.number} comment`,
          names: [`${redacted.leftOut} redacted secret line${redacted.leftOut === 1 ? '' : 's'}`]
        })
      }
      allComments.push({
        authorKind:
          ev.actor.kind === 'owner' ? 'owner' : ev.actor.kind === 'bot' ? 'bot' : 'system',
        text: redacted.text,
        createdAt: ev.createdAt
      })
    }
    const comments = allComments.slice(-500)
    if (allComments.length > 500) {
      warnings.push({
        kind: 'item-comment',
        name: `item #${item.number}`,
        reason: `omitted ${allComments.length - 500} older comment(s) exceeding the 500-comment bundle limit`
      })
    }

    const titleRedacted = redactBotText(item.title)
    const descriptionRedacted =
      item.description !== null ? redactBotText(item.description) : undefined
    const doneMeansRedacted = item.doneMeans !== null ? redactBotText(item.doneMeans) : undefined
    const redactedCount =
      titleRedacted.leftOut +
      (descriptionRedacted?.leftOut ?? 0) +
      (doneMeansRedacted?.leftOut ?? 0)
    if (redactedCount > 0) {
      addSecretRequirement(secretsRequired, {
        scope: 'file',
        target: `item #${item.number}`,
        names: [`${redactedCount} redacted secret line${redactedCount === 1 ? '' : 's'}`]
      })
    }

    exported.push({
      bundleId,
      sourceNumber: item.number,
      title: titleRedacted.text.slice(0, 200),
      ...(descriptionRedacted ? { description: descriptionRedacted.text } : {}),
      ...(doneMeansRedacted ? { doneMeans: doneMeansRedacted.text } : {}),
      status: item.status as BotMigrationItem['status'],
      ...(waitNote ? { waitNote } : {}),
      links: cappedLinks,
      droppedLinks: cappedDroppedLinks,
      comments
    })
  }
  return exported
}
