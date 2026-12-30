import { useCallback, useMemo } from 'react'
import { RowBoundary } from '../../../../components/feedback/RowBoundary'
import { useHostUpdateToast } from '../../../../host-update-notice/HostUpdateNotice'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatTurnJournal } from '../../../../../../src/shared/native-chat/transcript/turns/native-chat-turn-membership'
import type { NativeChatTaskListPredecessors } from '../../../../../../src/shared/native-chat/input/task-lists/native-chat-task-list-history'
import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import { MobileNativeChatUnreadableRow } from '../messages/MobileNativeChatUnreadableRow'
import { MobileNativeChatRow } from './MobileNativeChatRowItemSource'
import { mobileNativeChatUnsentNotices } from '../../status/mobile-native-chat-unsent-notices'
import type { useMobileNativeChatTurnDisclosure } from '../turn-state/use-mobile-native-chat-turn-disclosure'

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
}): ({ item, index }: { item: NativeChatMessage; index: number }) => React.JSX.Element {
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
    ({ item, index }) => (
      <RowBoundary
        key={`${scope}\0${rowKeyOf(item)}`}
        of={item}
        fallback={
          <MobileNativeChatUnreadableRow
            message={item}
            index={index}
            lookups={lookups}
            fontScale={fontScale}
          />
        }
      >
        <MobileNativeChatRow
          message={item}
          index={index}
          lookups={lookups}
          {...{ scope, fontScale, structuredActivityUi, onToggleTurn }}
        />
      </RowBoundary>
    ),
    [scope, rowKeyOf, lookups, fontScale, structuredActivityUi, onToggleTurn]
  )
}
