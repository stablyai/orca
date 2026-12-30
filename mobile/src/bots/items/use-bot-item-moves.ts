// The owner's status changes and snoozes from the phone: one call per action (a bulk move too), one mail
// per move and none for a snooze. The items show the change from the tap, and go back if it fails. The toast
// names what happened, with Undo for a close, which goes once that has passed: closing ends the item's
// question, so moving it back would not. A failed move keeps the selection, and a dropped connection says
// the change may have landed rather than retrying.
import { useState } from 'react'
import type { BotItem, BotItemStatus } from '../../../../src/shared/bots/items/bot-items'
import { rereadBotItemViews } from '../../../../src/shared/bots/items/bot-item-view-rereads'
import { botItemStatusName } from '../../../../src/shared/bots/items/bot-item-status-name'
import { BOTS_ITEM_CANCEL_NO_REASON_CAPABILITY } from '../../../../src/shared/bot-runtime-capabilities'
import { useRouteCapability } from '../../worktree/execution-hosts/use-route-capability'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { Translate } from '../../i18n/mobile-i18n'
import { getUiIntlLocale } from '../../i18n/ui-intl-locale'
import { triggerError } from '../../platform/haptics/haptics'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { botItemAskCardKey } from './bot-item-ask-card-drafts'
import {
  botItemMoves,
  botItemStatusChange,
  dropBotItemMoves,
  holdBotItemMove
} from './bot-item-held-moves'
import { setBotItemsStatus, snoozeBotItems, type BotItemWriteOutcome } from './bot-item-operations'
import { formatPhoneSnoozeTime } from './bot-item-snooze-time'
import type { ToastContent } from '../../components/feedback/toast-content'
import { holdItemsClose, sendHeldCloses } from './needs-you-held-answers'

type BotItemMoves = {
  /** Resolves true once the host took the change, or at once for a close, which its toast can undo. */
  move: (items: readonly BotItem[], to: BotItemStatus, reason?: string) => Promise<boolean>
  /** Snoozes until `until`, or brings back with null; resolves true once the host took it. */
  snooze: (items: readonly BotItem[], until: number | null) => Promise<boolean>
  busy: boolean
}

export function useBotItemMoves({
  client,
  hostKey,
  hostName,
  showToast
}: {
  client: RpcClient | null
  /** The phone's key for the items' host (`hostBotsKey`). */
  hostKey: string
  hostName: string
  showToast: (toast: string | ToastContent) => void
}): BotItemMoves {
  const t = useMobileTranslation()
  const [busy, setBusy] = useState(false)
  const cancelTakesNoReason = useRouteCapability(BOTS_ITEM_CANCEL_NO_REASON_CAPABILITY)
  const send = async (
    write: (client: RpcClient) => Promise<BotItemWriteOutcome>
  ): Promise<BotItemWriteOutcome> => {
    if (!client) {
      return { kind: 'not-sent' }
    }
    setBusy(true)
    await sendHeldCloses()
    const result = await write(client)
    setBusy(false)
    return result
  }
  // An open page reads what the write left in Activity, ahead of the bot's own change notice.
  const reread = (items: readonly BotItem[]) =>
    items.forEach((item) =>
      rereadBotItemViews(botItemAskCardKey(hostKey, item.owner.botId, item.uid))
    )
  const move = async (items: readonly BotItem[], to: BotItemStatus, reason?: string) => {
    const write = (rpc: RpcClient) =>
      setBotItemsStatus(
        rpc,
        items.map((item) => item.uid),
        to,
        reason,
        cancelTakesNoReason
      )
    if (client && (to === 'done' || to === 'canceled')) {
      dropBotItemMoves(hostKey, items)
      const { undo } = holdItemsClose(hostKey, items, to, async () => {
        const outcome = await write(client)
        if (outcome.kind === 'done') {
          return null
        }
        triggerError()
        return failedMoveText(items, to, outcome, hostName, t)
      })
      const onPress = () => {
        if (!undo()) {
          showToast(t('bots.needs.alreadySent', 'It was already sent.'))
        }
      }
      const label = t('bots.access.undo', 'Undo')
      showToast({ message: movedText(items, to, t), action: { label, onPress } })
      return true
    }
    const putBack = holdBotItemMove(
      hostKey,
      items.filter((item) => botItemMoves(item, to, reason)),
      botItemStatusChange(to, reason)
    )
    const outcome = await send(write)
    if (outcome.kind === 'done') {
      showToast(movedText(items, to, t))
      reread(items)
      return true
    }
    putBack()
    triggerError()
    showToast(failedMoveText(items, to, outcome, hostName, t))
    return false
  }
  const snooze = async (items: readonly BotItem[], until: number | null) => {
    const putBack = holdBotItemMove(hostKey, items, { snoozedUntil: until })
    const outcome = await send((rpc) => snoozeBotItems(rpc, items, until))
    if (outcome.kind === 'done') {
      showToast(snoozedText(items, until, t))
      reread(items)
      return true
    }
    putBack()
    triggerError()
    const why = botItemWriteFailure(outcome, hostName, t)
    showToast(
      outcome.kind === 'unknown'
        ? why
        : t('bots.items.toast.snoozeFailed', 'Couldn’t snooze: {{why}}', { why })
    )
    return false
  }
  return { move, snooze, busy }
}

function snoozedText(items: readonly BotItem[], until: number | null, t: Translate): string {
  const [only] = items
  const when = until === null ? '' : formatPhoneSnoozeTime(until, Date.now(), getUiIntlLocale())
  if (items.length === 1 && only) {
    return until === null
      ? t('bots.items.toast.unsnoozedOne', 'Unsnoozed {{title}}', { title: only.title })
      : t('bots.items.toast.snoozedOne', 'Snoozed {{title}} until {{when}}', {
          title: only.title,
          when
        })
  }
  return until === null
    ? t('bots.items.toast.unsnoozedMany', 'Unsnoozed {{count}} items', { count: items.length })
    : t('bots.items.toast.snoozedMany', 'Snoozed {{count}} items until {{when}}', {
        count: items.length,
        when
      })
}

function movedText(items: readonly BotItem[], to: BotItemStatus, t: Translate): string {
  const [only] = items
  if (items.length === 1 && only) {
    return to === 'done'
      ? t('bots.items.toast.markedDone', 'Marked {{title}} done', { title: only.title })
      : to === 'canceled'
        ? t('bots.items.toast.canceledOne', 'Canceled {{title}}', { title: only.title })
        : t('bots.items.toast.movedOne', 'Moved {{title}} to {{status}}', {
            title: only.title,
            status: botItemStatusName(to, t)
          })
  }
  return t('bots.items.toast.movedMany', 'Moved {{count}} items to {{status}}', {
    count: items.length,
    status: botItemStatusName(to, t)
  })
}

/** Why a move didn't land, in the words the toast uses. */
export function botItemWriteFailure(
  outcome: Exclude<BotItemWriteOutcome, { kind: 'done' }>,
  hostName: string,
  t: Translate
): string {
  switch (outcome.kind) {
    case 'refused':
      return outcome.message
    case 'unknown':
      return t(
        'bots.items.write.unknown',
        'The connection dropped while sending, so it may have arrived. Check Activity after it reconnects before sending again.'
      )
    case 'not-sent':
      return t('bots.items.write.offline', '{{host}} is offline.', { host: hostName })
  }
}

function failedMoveText(
  items: readonly BotItem[],
  to: BotItemStatus,
  outcome: Exclude<BotItemWriteOutcome, { kind: 'done' }>,
  hostName: string,
  t: Translate
): string {
  const why = botItemWriteFailure(outcome, hostName, t)
  if (outcome.kind === 'unknown') {
    return why
  }
  return items.length === 1 && to === 'done'
    ? t('bots.items.toast.doneFailed', 'Couldn’t mark it done: {{why}}', { why })
    : t('bots.items.toast.moveFailed', 'Couldn’t move {{count}} items: {{why}}', {
        count: items.length,
        why,
        defaultValue_one: 'Couldn’t move it: {{why}}'
      })
}
