// RPC-side close guard enforcement for bot item writes (`done`, `cancel`, `set --status done|canceled`).
import {
  assertBotItemCloseAllowed,
  assertBotItemCloseForceArgs,
  inspectBotItemCloseGuard
} from '../../../bots/bot-item-close-guard'
import { linkWords } from '../../../bots/bot-items-input'
import type { BotItemRecord } from '../../../bots/bot-items-schema'
import { assertBotItemOwnerWrite } from '../../../bots/bot-items-tables'
import type { RpcContext } from '../core'
import type { BotItemWriter } from './bots-items-caller'

/** Refreshes non-terminal linked PRs once and refuses closing while open work remains unless `--force` is set. */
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
  const [view] = await botItems.views([item])
  const inspection = await inspectBotItemCloseGuard(view?.links ?? [], (ref) =>
    botItems.refreshPrState(ref)
  )
  assertBotItemCloseAllowed(item, to, inspection.openWork)
  return { checkedLinks: rawLinks.map(linkWords) }
}
