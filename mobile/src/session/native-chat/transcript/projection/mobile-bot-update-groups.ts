import { workerDockActivityBadge } from '../../../../../../src/shared/orchestration/workers/worker-activity-badge'
import { automationHookId } from '../../../../../../src/shared/automation-event-triggers'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { nativeChatBotChatRowKind } from '../../../../../../src/shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import { nativeChatNoticeBlock } from '../../../../../../src/shared/native-chat/transcript/notices/native-chat-notice'
import { mergedRunFailures } from '../../../../../../src/shared/native-chat/transcript/events/native-chat-event-plan'
import { isAgentOwnItemStatusNote } from '../../../../../../src/shared/bots/bot-item-note'
import { mailNoticeMessageIds } from '../../../../../../src/shared/bots/bot-request-card-view'
import { isNativeChatOrcaCard } from '../../../../../../src/shared/native-chat/native-chat-orca-card'
import { isBotItemMail } from '../../../../../../src/shared/bots/bot-item-note-runs'
import { agentSenderIdentities } from '../../../../../../src/shared/orchestration/mailbox/agent-sender-resolution'
import {
  workerDockNeedsAttention,
  type WorkerDockEntry
} from '../../../../../../src/shared/orchestration/dock/worker-dock'
import type { MobileNativeChatTurnDisclosureResult } from '../turn-state/mobile-native-chat-turn-disclosure-types'

export type MobileBotUpdateGroup = {
  key: string
  openKeys: string[]
  updates: NativeChatMessage[]
}

function detailKey(row: NativeChatMessage): string {
  if (row.from) {
    return `agent-message:${row.queuedMessageId ?? row.id}`
  }
  return row.automationRun ? `automation-run:${row.id}` : `automation-row:${row.id}`
}

export function mobileBotUpdateKey(row: NativeChatMessage) {
  return `bot-fold:${row.mergedEvents?.at(-1)?.id ?? row.id}`
}

export function mobileBotUpdateGroups(
  rows: readonly NativeChatMessage[],
  resolveRow: MobileNativeChatTurnDisclosureResult['resolveRow'],
  receipts: ReadonlyMap<string, unknown> | null,
  workers: readonly WorkerDockEntry[] = [],
  foldedMail: ReadonlySet<string> | undefined,
  read: (key: string) => boolean | undefined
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
  function flush() {
    if (updates.length >= 2) {
      // A page prepended to an open group may change its first member.
      const keys = updates.map(mobileBotUpdateKey)
      const key = keys[0]!
      const openKeys = keys.filter(read)
      // A second arrival must not close a standalone row the reader opened.
      if (
        !keys.some((id) => read(id) !== undefined) &&
        updates.some((row) => read(detailKey(row)))
      ) {
        openKeys.push(key)
      }
      const group = { key, openKeys, updates }
      for (const row of updates) {
        groups.set(row.id, group)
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
    if (
      receipts?.has(row.id) ||
      mergedRunFailures(row) ||
      (dispatch && attention.has(dispatch)) ||
      needsAttention
    ) {
      flush()
      return
    }
    const hidden =
      isBotItemMail(row) ||
      (row.role === 'system' && row.blocks.length === 0 && !isNativeChatOrcaCard(row))
    if (!hidden && nativeChatBotChatRowKind(row) !== 'update') {
      flush()
      return
    }
    // Mobile cards own live sign-in and request actions. Group only passive activity rows.
    const saved = row.automationSaved?.automation
    const notice = row.role === 'system' ? nativeChatNoticeBlock(row.blocks) : undefined
    if (
      !hidden &&
      (!(
        row.from ||
        row.agentStart ||
        row.automationRun ||
        saved ||
        row.waitEnded ||
        (row.botItemNote && isAgentOwnItemStatusNote(row.botItemNote)) ||
        notice?.botContext !== undefined ||
        notice?.tidyUp !== undefined
      ) ||
        (saved && !saved.once && automationHookId(saved)))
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
    const ids = foldedMail?.size ? mailNoticeMessageIds(row.from) : []
    if (!hidden && !(ids.length && ids.every((id) => foldedMail?.has(id)))) {
      updates.push(row)
    }
  })
  flush()
  return groups
}
