import { workerDockActivityBadge } from '../../../../../../src/shared/orchestration/workers/worker-activity-badge'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  nativeChatBotChatRowKind,
  nativeChatSavedAutomationDrawsWebhookCard
} from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { nativeChatNoticeBlock } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'
import { isAgentOwnItemStatusNote } from '../../../../../../src/shared/bots/items/bot-item-note'
import { mailNoticeMessageIds } from '../../../../../../src/shared/bots/requests/bot-request-card-view'
import { isNativeChatOrcaCard } from '../../../../../../src/shared/native-chat/native-chat-orca-card'
import { isBotItemMail } from '../../../../../../src/shared/bots/items/bot-item-note-runs'
import { agentMessagePrimarySender } from '../../../../../../src/shared/agent-session/view/messages/agent-message-presentation'
import { agentSenderIdentities } from '../../../../../../src/shared/orchestration/mailbox/agent-sender-resolution'
import {
  workerDockNeedsAttention,
  type WorkerDockEntry
} from '../../../../../../src/shared/orchestration/dock/worker-dock'
import type { MobileNativeChatTurnDisclosureResult } from '../turn-state/mobile-native-chat-turn-disclosure-types'

export type MobileBotUpdateGroup = {
  updates: NativeChatMessage[]
  /** Who every update came from, e.g. one automation's runs; null when several share the gap. */
  source: string | null
}

/** A gap with more sources than this folds them all into one "N updates" row. */
const SOURCE_ROWS = 3

/** Who sent an update: an automation's runs share one source, as do one agent's messages. */
export function mobileBotUpdateSource(row: NativeChatMessage): string {
  const notice = row.role === 'system' ? nativeChatNoticeBlock(row.blocks) : undefined
  const automation = notice?.automationResult?.automationId ?? row.automationRun?.automation.id
  if (automation) {
    return `automation:${automation}`
  }
  const sender = row.from ? agentMessagePrimarySender(row.from) : undefined
  return sender ? `agent:${sender.party.address}` : `row:${row.id}`
}

/** A run that didn't finish; it folds with its automation's other runs, and the row counts it. */
export function isUnfinishedRun(row: NativeChatMessage): boolean {
  const notice = row.role === 'system' ? nativeChatNoticeBlock(row.blocks) : undefined
  return notice?.automationResult?.outcome === 'couldNotFinish'
}

/** What a bot chat folds: background updates, whichever way they ended. */
export function isMobileBotUpdate(row: NativeChatMessage): boolean {
  return nativeChatBotChatRowKind(row) === 'update' || isUnfinishedRun(row)
}

/** What came on its own for the turn breaks: an update, or a webhook's setup card, which ends a fold
 *  but still arrives like one. */
export function isMobileBotArrival(row: NativeChatMessage): boolean {
  return isMobileBotUpdate(row) || nativeChatSavedAutomationDrawsWebhookCard(row.automationSaved)
}

/** `hidden`: draws nothing (item mail, a row emptied by a fold, mail its request card shows), so it
 *  neither joins nor ends a run of updates. `kept`: ends one. A worker's receipt sits under its row, so
 *  that row stands alone. */
export type MobileBotRowRole = 'hidden' | 'update' | 'kept'

export function mobileBotRowRole(
  row: NativeChatMessage,
  receipts: ReadonlyMap<string, unknown> | null,
  foldedMail: ReadonlySet<string> | undefined
): MobileBotRowRole {
  if (receipts?.has(row.id)) {
    return 'kept'
  }
  const mail = foldedMail?.size ? mailNoticeMessageIds(row.from) : []
  if (
    isBotItemMail(row) ||
    (row.role === 'system' && row.blocks.length === 0 && !isNativeChatOrcaCard(row)) ||
    (mail.length > 0 && mail.every((id) => foldedMail?.has(id)))
  ) {
    return 'hidden'
  }
  return isMobileBotUpdate(row) ? 'update' : 'kept'
}

/** A row's part in the update times. A webhook's setup card ends a fold but still arrives on its own
 *  and says no time itself, so it counts as an update here. */
export function mobileBotStampRole(
  row: NativeChatMessage,
  receipts: ReadonlyMap<string, unknown> | null,
  foldedMail: ReadonlySet<string> | undefined
): MobileBotRowRole {
  const role = mobileBotRowRole(row, receipts, foldedMail)
  return role === 'kept' &&
    !receipts?.has(row.id) &&
    nativeChatSavedAutomationDrawsWebhookCard(row.automationSaved)
    ? 'update'
    : role
}

export function mobileBotUpdateGroups(
  rows: readonly NativeChatMessage[],
  resolveRow: MobileNativeChatTurnDisclosureResult['resolveRow'],
  receipts: ReadonlyMap<string, unknown> | null,
  workers: readonly WorkerDockEntry[] = [],
  foldedMail: ReadonlySet<string> | undefined
) {
  const attention = new Set(
    workers.flatMap((worker) =>
      workerDockNeedsAttention(worker.state) ||
      worker.state === 'unavailable' ||
      workerDockActivityBadge(worker) === 'coordinator'
        ? [`dispatch:${worker.dispatchId}`]
        : []
    )
  )
  const localDispatch = new Map<string, string>()
  const groups = new Map<string, MobileBotUpdateGroup>()
  let updates: NativeChatMessage[] = []
  function group(members: NativeChatMessage[], source: string | null) {
    const value = { updates: members, source }
    for (const row of members) {
      groups.set(row.id, value)
    }
  }
  function flush() {
    const bySource = new Map<string, NativeChatMessage[]>()
    for (const row of updates) {
      const source = mobileBotUpdateSource(row)
      const members = bySource.get(source)
      if (members) {
        members.push(row)
      } else {
        bySource.set(source, [row])
      }
    }
    if (bySource.size > SOURCE_ROWS && updates.length >= 2) {
      group(updates, null)
    } else {
      for (const [source, members] of bySource) {
        if (members.length >= 2) {
          group(members, source)
        }
      }
    }
    updates = []
  }
  rows.forEach((row, index) => {
    const dispatch = row.agentStartDispatchId ? `dispatch:${row.agentStartDispatchId}` : undefined
    const needsAttention =
      attention.size > 0 &&
      row.from?.senders.some((sender) => {
        const ids = [sender.party.address, ...agentSenderIdentities(sender, undefined)]
        if (dispatch) {
          for (const id of ids) {
            localDispatch.set(id, dispatch)
          }
          return false
        }
        // A local worker's start can be outside the loaded page. Keep ambiguous updates visible.
        const owner =
          ids.find((id) => id.startsWith('dispatch:')) ??
          ids.map((id) => localDispatch.get(id)).find(Boolean)
        return !owner || attention.has(owner)
      })
    const role = mobileBotRowRole(row, receipts, foldedMail)
    const hidden = role === 'hidden'
    if (role === 'kept' || (dispatch && attention.has(dispatch)) || needsAttention) {
      flush()
      return
    }
    // Mobile cards own live sign-in and request actions. Group only passive activity rows.
    const notice = row.role === 'system' ? nativeChatNoticeBlock(row.blocks) : undefined
    if (
      !hidden &&
      !(
        row.from ||
        row.agentStart ||
        row.automationRun ||
        row.automationSaved ||
        row.waitEnded ||
        (row.botItemNote && isAgentOwnItemStatusNote(row.botItemNote)) ||
        // An automation's result note is passive like its run, so an hourly automation folds.
        notice?.automationResult !== undefined ||
        notice?.botContext !== undefined ||
        notice?.tidyUp !== undefined
      )
    ) {
      flush()
      return
    }
    const turn = resolveRow(index, row)
    if (
      turn.turnStatus ||
      turn.turnDiff ||
      turn.hasReceipt ||
      turn.workRun ||
      turn.joinsWorkRun ||
      turn.foldedAway
    ) {
      flush()
      return
    }
    if (!hidden) {
      updates.push(row)
    }
  })
  flush()
  return groups
}
