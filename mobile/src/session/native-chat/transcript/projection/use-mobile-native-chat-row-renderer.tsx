import { useCallback, useMemo } from 'react'
import { useHostUpdateToast } from '../../../../host-update-notice/HostUpdateNotice'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatTurnJournal } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import type { NativeChatTaskListPredecessors } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list-history'
import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import { MobileNativeChatRow } from './MobileNativeChatRowItemSource'
import { mobileNativeChatUnsentNotices } from '../../status/mobile-native-chat-unsent-notices'
import type { useMobileNativeChatTurnDisclosure } from '../turn-state/use-mobile-native-chat-turn-disclosure'

export type MobileNativeChatListItem = {
  item: NativeChatMessage
  index: number
  leadingGap?: number
}

export function useMobileNativeChatRowRenderer({
  scope,
  rowKeyOf,
  runOwners,
  taskListPredecessors,
  fontScale,
  structuredActivityUi,
  turns,
  turnJournal,
  agent,
  receipts,
  actionablePromptIds
}: {
  scope: string
  rowKeyOf: (message: NativeChatMessage) => string
  runOwners: ReadonlyMap<string, string>
  /** The last plan each task-list tool wrote before each row, by row id. */
  taskListPredecessors: ReadonlyMap<string, NativeChatTaskListPredecessors>
  fontScale: number
  structuredActivityUi: boolean
  turns: ReturnType<typeof useMobileNativeChatTurnDisclosure>
  turnJournal: NativeChatTurnJournal | null
  agent: string | null | undefined
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null
  actionablePromptIds: readonly string[] | undefined
}): (row: MobileNativeChatListItem) => React.JSX.Element {
  const t = useMobileTranslation()
  // Once per chat: a notice only a newer Orca fixes names the chat's computer.
  const hostUpdateLine = useHostUpdateToast().message
  const unsent = useMemo(
    () => mobileNativeChatUnsentNotices(turnJournal, agent, t, hostUpdateLine),
    [turnJournal, agent, t, hostUpdateLine]
  )
  const { resolveRow: resolveTurnRow, onToggleTurn } = turns
  const lookups = useMemo(
    () => ({
      rowKeyOf,
      runOwners,
      taskListPredecessors,
      unsentNotices: unsent.texts,
      unsentHostUpdates: unsent.hostUpdates,
      receipts,
      actionablePromptIds,
      resolveTurnRow
    }),
    [
      rowKeyOf,
      runOwners,
      taskListPredecessors,
      unsent,
      receipts,
      actionablePromptIds,
      resolveTurnRow
    ]
  )
  return useCallback(
    ({ item, index, leadingGap }) => (
      <MobileNativeChatRow
        key={`${scope}\0${rowKeyOf(item)}`}
        message={item}
        index={index}
        lookups={lookups}
        rowGap={leadingGap}
        {...{ scope, fontScale, structuredActivityUi, onToggleTurn }}
      />
    ),
    [scope, rowKeyOf, lookups, fontScale, structuredActivityUi, onToggleTurn]
  )
}
