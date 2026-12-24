import type { MobileSessionItemNavigation } from '../../../mobile-session-item-target'
import { MobileNativeChatInBotChatContext } from '../../mobile-native-chat-bot-identity'
import { useCallback, useMemo, useContext } from 'react'
import { mobileNativeChatRowId } from '../viewport/mobile-native-chat-reading-place'
import { useMobileFoldedRequestMail } from '../bot-cards/mobile-bot-request-folded-mail'
import { View } from 'react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { MobileBotUpdateGroupRow } from '../messages/MobileBotUpdateGroupRow'
import type { MobileNativeChatTurnDisclosureResult } from '../turn-state/mobile-native-chat-turn-disclosure-types'
import type { useMobileNativeChatRowRenderer } from './use-mobile-native-chat-row-renderer'
import { MOBILE_NATIVE_CHAT_GAP } from './mobile-native-chat-row-gaps'
import { mobileBotUpdateStamps } from './mobile-bot-update-stamps'
import {
  MobileNativeChatStampContext,
  MobileNativeChatTimeStamp
} from '../messages/MobileNativeChatTimeStamp'
import { mobileBotStampRole, mobileBotUpdateGroups } from './mobile-bot-update-groups'

export function useMobileBotUpdateList(
  { listMessages, resolveRow, presentation }: MobileNativeChatTurnDisclosureResult,
  renderItem: ReturnType<typeof useMobileNativeChatRowRenderer>,
  {
    keyOf,
    workerReceipts,
    workerDock,
    fontScale,
    itemNavigation
  }: {
    keyOf: (row: NativeChatMessage) => string
    workerReceipts: Parameters<typeof mobileBotUpdateGroups>[2]
    workerDock: Parameters<typeof mobileBotUpdateGroups>[3]
    fontScale: number
    itemNavigation?: MobileSessionItemNavigation | null
  }
) {
  const enabled = useContext(MobileNativeChatInBotChatContext)
  const foldedMail = useMobileFoldedRequestMail(enabled)
  const groups = useMemo(
    () =>
      enabled
        ? mobileBotUpdateGroups(listMessages, resolveRow, workerReceipts, workerDock, foldedMail)
        : null,
    [enabled, listMessages, resolveRow, workerReceipts, workerDock, foldedMail]
  )
  const stamps = useMemo(
    () =>
      enabled
        ? mobileBotUpdateStamps(
            listMessages,
            (row) => mobileBotStampRole(row, workerReceipts, foldedMail),
            (index, row) => resolveRow(index, row).rowGap === MOBILE_NATIVE_CHAT_GAP.newTurn
          )
        : null,
    [enabled, listMessages, resolveRow, workerReceipts, foldedMail]
  )
  const target = itemNavigation?.target.itemId
  const targetGroup = target ? groups?.get(target) : undefined
  const projection = useMemo(() => {
    if (!groups?.size) {
      return null
    }
    const indices: number[] = []
    // A group draws one row where its first update is, so what arrives later never moves it; a linked
    // member's group draws them all.
    const rows = listMessages.filter((row, index) => {
      const group = groups.get(row.id)
      if (group && group !== targetGroup && group.updates[0] !== row) {
        return false
      }
      indices.push(index)
      return true
    })
    const runs = new Map<number, readonly NativeChatMessage[]>()
    if (presentation.workRuns.heads.size) {
      rows.forEach((row, index) => {
        const run = resolveRow(indices[index]!, row).workRun
        if (run) {
          runs.set(index, run)
        }
      })
    }
    const indexOf = new Map(listMessages.map((row, index) => [row.id, index]))
    return { indices, rows, runs, indexOf }
  }, [groups, listMessages, targetGroup, presentation.workRuns.heads, resolveRow])
  const resolve = useCallback(
    (index: number, row: NativeChatMessage) => resolveRow(projection?.indices[index] ?? index, row),
    [projection, resolveRow]
  )
  const renderRow = useCallback(
    ({ item, index }: { item: NativeChatMessage; index: number }) => {
      const group = groups?.get(item.id)
      const original = { item, index: projection?.indices[index] ?? index }
      if (!group) {
        return renderItem(original)
      }
      if (group === targetGroup) {
        return renderItem(original)
      }
      const gap = resolveRow(original.index, item).rowGap ?? 0
      return (
        <View
          testID={mobileNativeChatRowId(keyOf(item))}
          style={gap > 0 ? { paddingTop: gap } : undefined}
        >
          <MobileNativeChatTimeStamp fontScale={fontScale} />
          <MobileBotUpdateGroupRow
            group={group}
            fontScale={fontScale}
            renderMember={(row, stamped) => (
              // In a sheet each update says its own time, not the group's.
              <MobileNativeChatStampContext
                value={
                  stamped && row.timestamp !== null
                    ? { from: row.timestamp, to: row.timestamp }
                    : null
                }
              >
                {renderItem({ item: row, index: projection?.indexOf.get(row.id) ?? 0 })}
              </MobileNativeChatStampContext>
            )}
          />
        </View>
      )
    },
    [groups, projection, renderItem, targetGroup, fontScale, keyOf, resolveRow]
  )
  const render = useCallback(
    (row: { item: NativeChatMessage; index: number }) => {
      const drawn = renderRow(row)
      const stamp = stamps?.get(row.item.id)
      return stamp ? (
        <MobileNativeChatStampContext value={stamp}>{drawn}</MobileNativeChatStampContext>
      ) : (
        drawn
      )
    },
    [renderRow, stamps]
  )
  return {
    list: projection
      ? { rows: projection.rows, runs: projection.runs, resolveRow: resolve, renderItem: render }
      : { rows: listMessages, runs: presentation.workRuns.heads, resolveRow, renderItem: render }
  }
}
