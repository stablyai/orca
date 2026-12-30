// Release an open item's cleanup hold for one checkout, only while its linked Dispatch and PR work is settled.
import type { BotItemLinkView, BotItemWorkerState } from '#shared/bots/items/bot-items'
import { BotItemError } from '../../../../../bots/items/bot-item-error'
import { inspectBotItemCloseGuard } from '../../../../../bots/items/bot-item-close-guard'
import { normalizePathForContainment } from '../../../../../bots/items/bot-item-file-path-containment'
import {
  linkWords,
  type BotItemBotActor,
  type BotItemLinkInput,
  type BotItemOwnerActor,
  type BotItemWriteOutcome
} from '../../../../../bots/items/bot-items-input'
import { assertBotItemOwnerWrite } from '../../../../../bots/items/bot-items-tables'
import type { BotItemRecord, BotItemLinkRecord } from '../../../../../bots/items/bot-items-schema'
import type { RpcContext } from '../../../core'

const SETTLED_WORKER_STATES: Partial<Record<BotItemWorkerState, true>> = {
  completed: true,
  failed: true,
  stopped: true
}

function releasedLinksOf(
  rawLinks: readonly BotItemLinkRecord[],
  views: readonly BotItemLinkView[]
): BotItemLinkInput[] {
  const blockers: string[] = []
  const released: BotItemLinkInput[] = []
  for (const [index, raw] of rawLinks.entries()) {
    const view = views[index]
    if (raw.kind === 'dispatch') {
      const state = view?.kind === 'dispatch' ? view.state : 'unknown'
      if (SETTLED_WORKER_STATES[state] !== true) {
        blockers.push(`- Worker dispatch:${raw.ref} is ${state}.`)
        continue
      }
      if (view?.kind === 'dispatch' && view.pr !== null) {
        const pr = view.pr
        if (!pr.shown) {
          blockers.push(`- Worker dispatch:${raw.ref} has an unverified PR.`)
          continue
        }
        if (pr.state !== 'merged') {
          blockers.push(`- Worker dispatch:${raw.ref} has a PR still ${pr.state}.`)
          continue
        }
      }
      released.push({ kind: 'dispatch', ref: raw.ref })
      continue
    }
    if (raw.kind === 'pr' || (raw.kind === 'url' && view?.kind === 'pr')) {
      if (view?.kind !== 'pr' || view.pr?.shown !== true || view.pr.state !== 'merged') {
        const state =
          view?.kind === 'pr' && view.pr?.shown === true ? view.pr.state : 'unknown state'
        blockers.push(`- PR ${raw.ref} is ${state}.`)
        continue
      }
      released.push({ kind: raw.kind, ref: raw.ref })
    }
  }
  if (blockers.length > 0) {
    throw new BotItemError(
      'item_has_open_work',
      ['This item still has linked work that cleanup must keep:', ...blockers].join('\n')
    )
  }
  return released
}

export async function releaseBotItemCleanupHold(args: {
  context: RpcContext
  item: BotItemRecord
  checkout: string
  actor: BotItemBotActor | BotItemOwnerActor
  reason?: string
}): Promise<BotItemWriteOutcome & { released?: string[] }> {
  const { context, item, checkout, actor, reason } = args
  const checkoutKey = normalizePathForContainment(checkout)
  if (!checkoutKey) {
    throw new BotItemError('invalid_argument', 'Name the checkout whose cleanup hold to release.')
  }
  assertBotItemOwnerWrite(item, actor)
  context.signal?.throwIfAborted()
  const { botItems } = context.runtime.parts.bots
  const rawLinks = await botItems.store().links(item.uid)
  if (rawLinks.length === 0) {
    throw new BotItemError(
      'invalid_argument',
      `Item ${item.number} has no settled worker or merged PR link to release for cleanup.`
    )
  }
  context.signal?.throwIfAborted()
  const views = await botItems.join.readCloseGuardLinkViews(rawLinks)
  context.signal?.throwIfAborted()
  const { freshLinks } = await inspectBotItemCloseGuard(
    views,
    botItems.refreshPrState,
    Date.now,
    context.signal
  )
  context.signal?.throwIfAborted()
  const links = releasedLinksOf(rawLinks, freshLinks)
  if (links.length === 0) {
    throw new BotItemError(
      'invalid_argument',
      `Item ${item.number} has no settled worker or merged PR link to release for cleanup.`
    )
  }
  return botItems.store().releaseCleanupHold(
    item.uid,
    checkoutKey,
    links,
    actor,
    {
      checkedLinks: rawLinks.map(linkWords),
      ...(reason !== undefined ? { reason } : {})
    },
    Date.now()
  )
}
