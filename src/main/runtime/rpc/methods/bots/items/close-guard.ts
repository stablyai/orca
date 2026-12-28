// RPC-side close guard enforcement for bot item writes (`done`, `cancel`, `set --status done|canceled`).
import {
  assertBotItemCloseAllowed,
  inspectBotItemCloseGuard
} from '../../../../../bots/items/bot-item-close-guard'
import { assertBotItemCloseForceArgs, linkWords } from '../../../../../bots/items/bot-items-input'
import type { BotItemRecord } from '../../../../../bots/items/bot-items-schema'
import { assertBotItemOwnerWrite } from '../../../../../bots/items/bot-items-tables'
import { botHomeFolder } from '../../../../../bots/workspaces/bot-home'
import type { RpcContext } from '../../../core'
import type { BotItemWriter } from './items-caller'

export async function checkBotItemCloseGuard(args: {
  context: RpcContext
  writer: BotItemWriter
  item: BotItemRecord
  to: 'done' | 'canceled'
  note?: string
  reason?: string
  force?: boolean
}): Promise<{ checkedLinks?: string[] }> {
  const { context, writer, item, to, note, reason, force } = args
  context.signal?.throwIfAborted()
  assertBotItemOwnerWrite(item, writer.actor, to)
  assertBotItemCloseForceArgs({ to, note, reason, force })
  if (force) {
    return {}
  }
  const { botItems } = context.runtime
  const rawLinks = await botItems.store().links(item.uid)
  if (rawLinks.length === 0) {
    return { checkedLinks: [] }
  }
  context.signal?.throwIfAborted()
  const links = await botItems.join.readCloseGuardLinkViews(rawLinks)
  context.signal?.throwIfAborted()
  const ownerBot =
    context.runtime.bots.list().find((bot) => bot.id === item.ownerBotId) ?? writer.bot
  const botBaseDir = ownerBot.folder ? botHomeFolder(ownerBot) : undefined
  const { openWork } = await inspectBotItemCloseGuard(
    links,
    botItems.refreshPrState,
    Date.now,
    context.signal,
    botItems.listRegisteredWorktrees,
    botBaseDir
  )
  context.signal?.throwIfAborted()
  assertBotItemCloseAllowed(item, to, openWork)
  return { checkedLinks: rawLinks.map(linkWords) }
}
