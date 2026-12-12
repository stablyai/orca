import { MobileNativeChatInBotChatContext } from '../../mobile-native-chat-bot-identity'
import { useCallback, useMemo, useContext, useLayoutEffect } from 'react'
import { mobileNativeChatRowId } from '../viewport/mobile-native-chat-reading-place'
import { useMobileFoldedRequestMail } from '../bot-cards/mobile-bot-request-folded-mail'
import { View } from 'react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { useThemedStyles } from '../../../../theme/themed-styles'
import type { MobileNativeChatDisclosureStore } from '../viewport/mobile-native-chat-disclosure-store'
import { MobileBotUpdateGroupRow, stylesSheet } from '../messages/MobileBotUpdateGroupRow'
import type { MobileNativeChatTurnDisclosureResult } from '../turn-state/mobile-native-chat-turn-disclosure-types'
import type { useMobileNativeChatRowRenderer } from './use-mobile-native-chat-row-renderer'
import { mobileBotUpdateGroups } from './mobile-bot-update-groups'

export function useMobileBotUpdateList(
  { listMessages, resolveRow, presentation }: MobileNativeChatTurnDisclosureResult,
  renderItem: ReturnType<typeof useMobileNativeChatRowRenderer>,
  disclosures: MobileNativeChatDisclosureStore,
  {
    releaseFollow,
    keyOf,
    workerReceipts,
    workerDock,
    fontScale,
    target
  }: {
    releaseFollow: () => void
    keyOf: (row: NativeChatMessage) => string
    workerReceipts: Parameters<typeof mobileBotUpdateGroups>[2]
    workerDock: Parameters<typeof mobileBotUpdateGroups>[3]
    fontScale: number
    target?: string
  }
) {
  const enabled = useContext(MobileNativeChatInBotChatContext)
  const styles = useThemedStyles(stylesSheet)
  const foldedMail = useMobileFoldedRequestMail(enabled)
  const groups = useMemo(
    () =>
      enabled
        ? mobileBotUpdateGroups(
            listMessages,
            resolveRow,
            workerReceipts,
            workerDock,
            foldedMail,
            disclosures.read
          )
        : null,
    [enabled, listMessages, resolveRow, workerReceipts, workerDock, foldedMail, disclosures]
  )
  const targetGroup = target ? groups?.get(target) : undefined
  // Keep the target visible after the jump clears the navigation request.
  const projection = useMemo(() => {
    if (!groups?.size) {
      return null
    }
    const inherited: string[] = []
    const indices: number[] = []
    const rows = listMessages.filter((row, index) => {
      const group = groups.get(row.id)
      if (
        group?.updates[0] === row &&
        group.openKeys.includes(group.key) &&
        disclosures.read(group.key) === undefined
      ) {
        inherited.push(group.key)
      }
      if (
        group &&
        group.updates[0] !== row &&
        group !== targetGroup &&
        group.openKeys.length === 0
      ) {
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
    return { indices, rows, runs, inherited }
  }, [groups, listMessages, targetGroup, presentation.workRuns.heads, resolveRow, disclosures])
  // Once formed, the group stays open independently of the detail that revealed it.
  useLayoutEffect(() => {
    for (const key of projection?.inherited ?? []) {
      disclosures.write(key, true)
    }
  }, [projection, disclosures])
  const resolve = useCallback(
    (index: number, row: NativeChatMessage) => resolveRow(projection?.indices[index] ?? index, row),
    [projection, resolveRow]
  )
  const render = useCallback(
    ({ item, index }: { item: NativeChatMessage; index: number }) => {
      const group = groups?.get(item.id)
      const original = { item, index: projection?.indices[index] ?? index }
      if (!group) {
        return renderItem(original)
      }
      const open = targetGroup === group || group.openKeys.length > 0
      return (
        <View testID={mobileNativeChatRowId(keyOf(item))}>
          {group.updates[0] === item ? (
            <MobileBotUpdateGroupRow
              group={group}
              fontScale={fontScale}
              open={open}
              onToggle={() => {
                if (!open) {
                  releaseFollow()
                  disclosures.write(group.key, true)
                }
                for (const key of group.openKeys) {
                  disclosures.write(key, false)
                }
              }}
            />
          ) : null}
          {open ? (
            <View>
              <View pointerEvents="none" style={styles.rail} />
              {renderItem(original)}
            </View>
          ) : null}
        </View>
      )
    },
    [
      groups,
      projection,
      renderItem,
      targetGroup,
      disclosures,
      fontScale,
      styles,
      keyOf,
      releaseFollow
    ]
  )
  return {
    list: projection
      ? { rows: projection.rows, runs: projection.runs, resolveRow: resolve, renderItem: render }
      : { rows: listMessages, runs: presentation.workRuns.heads, resolveRow, renderItem },
    reveal: targetGroup ? () => disclosures.write(targetGroup.key, true) : undefined
  }
}
