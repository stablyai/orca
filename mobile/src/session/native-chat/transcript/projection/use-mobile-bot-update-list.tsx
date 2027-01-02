import { useMobileNativeChatItemNavigation } from '../viewport/use-mobile-native-chat-item-navigation'
import { useMobileChatFind } from '../find/use-mobile-chat-find'
import { MobileNativeChatInBotChatContext } from '../../mobile-native-chat-bot-identity'
import { useCallback, useMemo, useContext, useLayoutEffect } from 'react'
import { mobileNativeChatRowId } from '../viewport/mobile-native-chat-reading-place'
import { useMobileFoldedRequestMail } from '../bot-cards/mobile-bot-request-folded-mail'
import { View } from 'react-native'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import { nativeChatUserMessageFolds } from '#shared/native-chat/transcript/folding/native-chat-user-message-fold'
import { deriveNativeChatRowContent } from '#shared/native-chat/transcript/row-content/native-chat-row-content'
import { RowBoundary } from '../../../../components/feedback/RowBoundary'
import { MobileBotUpdateGroupRow } from '../messages/MobileBotUpdateGroupRow'
import { MobileNativeChatUnreadableLine } from '../messages/MobileNativeChatUnreadableRow'
import type { MobileNativeChatTurnDisclosureResult } from '../turn-state/mobile-native-chat-turn-disclosure-types'
import type { useMobileNativeChatRowRenderer } from './use-mobile-native-chat-row-renderer'
import { MOBILE_NATIVE_CHAT_GAP } from './mobile-native-chat-row-gaps'
import { mobileBotUpdateStamps } from './mobile-bot-update-stamps'
import {
  MobileNativeChatStampContext,
  MobileNativeChatTimeStamp
} from '../messages/MobileNativeChatTimeStamp'
import { mobileBotRowRole, mobileBotUpdateGroups } from './mobile-bot-update-groups'

type RowOptions = {
  workerReceipts: Parameters<typeof mobileBotUpdateGroups>[2]
  workerDock: Parameters<typeof mobileBotUpdateGroups>[3]
  fontScale: number
}

export function useMobileChatListNavigation(
  turns: MobileNativeChatTurnDisclosureResult,
  renderItem: ReturnType<typeof useMobileNativeChatRowRenderer>,
  options: RowOptions & Omit<Parameters<typeof useMobileNativeChatItemNavigation>[0], 'rows'>
) {
  const { rowKeys, navigation, hasMore, olderPages, loadEarlier, tail } = options
  const find = useMobileChatFind({
    scope: rowKeys.scope,
    rows: turns.listMessages,
    keyOf: rowKeys.keyOf,
    beginUserScroll: tail.beginUserScroll,
    hasMore,
    olderPages,
    loadEarlier
  })
  const { list } = useMobileBotUpdateList(turns, renderItem, {
    ...options,
    keyOf: rowKeys.keyOf,
    target: navigation?.target.itemId ?? find.row?.id
  })
  const linkJump = useMobileNativeChatItemNavigation({ ...options, rows: list.rows })
  const revealing = useRevealFindMatch(turns, !navigation && find.jump ? find.row : undefined)
  const itemJump = navigation ? linkJump : revealing ? undefined : find.jump
  return { list, itemJump, findBar: find.bar }
}

// Measure only after the matching row has its body and the whole message is visible.
function useRevealFindMatch(
  turns: MobileNativeChatTurnDisclosureResult,
  row: NativeChatMessage | undefined
) {
  const { listMessages, resolveRow, openTurn, openUserMessage } = turns
  const state = row && resolveRow(listMessages.indexOf(row), row)
  const turnKey = state?.foldedAway && !state.turnExpanded ? state.turnKey : undefined
  const messageId =
    row?.role === 'user' &&
    !state?.userMessageOpen &&
    nativeChatUserMessageFolds(deriveNativeChatRowContent(row.blocks).markdown)
      ? row.id
      : undefined
  useLayoutEffect(() => {
    if (turnKey !== undefined) {
      openTurn(turnKey)
    }
    if (messageId !== undefined) {
      openUserMessage(messageId)
    }
  }, [turnKey, messageId, openTurn, openUserMessage])
  return turnKey !== undefined || messageId !== undefined
}

function useMobileBotUpdateList(
  { listMessages, resolveRow, drawnRuns }: MobileNativeChatTurnDisclosureResult,
  renderItem: ReturnType<typeof useMobileNativeChatRowRenderer>,
  {
    keyOf,
    workerReceipts,
    workerDock,
    fontScale,
    target
  }: RowOptions & {
    keyOf: (row: NativeChatMessage) => string
    target?: string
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
            (row) => mobileBotRowRole(row, workerReceipts, foldedMail),
            (index, row) => resolveRow(index, row).rowGap === MOBILE_NATIVE_CHAT_GAP.newTurn
          )
        : null,
    [enabled, listMessages, resolveRow, workerReceipts, foldedMail]
  )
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
    if (drawnRuns.size) {
      rows.forEach((row, index) => {
        const run = resolveRow(indices[index]!, row).workRun
        if (run) {
          runs.set(index, run)
        }
      })
    }
    const indexOf = new Map(listMessages.map((row, index) => [row.id, index]))
    return { indices, rows, runs, indexOf }
  }, [groups, listMessages, targetGroup, drawnRuns, resolveRow])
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
          <RowBoundary
            of={[group]}
            fallback={<MobileNativeChatUnreadableLine fontScale={fontScale} />}
          >
            <MobileBotUpdateGroupRow
              group={group}
              fontScale={fontScale}
              renderMember={(row) => (
                // The stamp is the group's; its sheet says each update's own time.
                <MobileNativeChatStampContext value={null}>
                  {renderItem({ item: row, index: projection?.indexOf.get(row.id) ?? 0 })}
                </MobileNativeChatStampContext>
              )}
            />
          </RowBoundary>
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
      : { rows: listMessages, runs: drawnRuns, resolveRow, renderItem: render }
  }
}
