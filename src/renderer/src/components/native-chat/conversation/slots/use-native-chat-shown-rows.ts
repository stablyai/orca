import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { nativeChatShowsCiResultLines } from '../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import {
  foldPullRequestEventRows,
  withoutPullRequestEventRows
} from '../../../../../../shared/native-chat/transcript/notices/native-chat-pull-request-event'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { withJoinedRestartRows } from './native-chat-joined-restart-rows'
import type { NativeChatTurnRows } from './use-native-chat-turn-membership'

/** The rows the transcript draws (CI result lines fold when consecutive or leave when hidden),
 *  their turns, and the same rows as of their last change other than a streaming reply's text. */
export function useNativeChatShownRows(turnRows: NativeChatTurnRows): {
  messages: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  structureMessages: readonly NativeChatMessage[] | undefined
} {
  const showCiResultLines = useAppStoreKey('settings', (settings) =>
    nativeChatShowsCiResultLines(settings)
  )
  const shown = useMemo(
    () =>
      withJoinedRestartRows(
        showCiResultLines
          ? foldPullRequestEventRows(turnRows)
          : withoutPullRequestEventRows(turnRows)
      ),
    [showCiResultLines, turnRows]
  )
  const { structureMessages, turnKeys } = turnRows
  // Built from the saved rows, so it and the turns it pairs with hold while a reply streams.
  const structure = useMemo(() => {
    if (!structureMessages) {
      return undefined
    }
    const rows = { messages: structureMessages, turnKeys }
    return withJoinedRestartRows(
      showCiResultLines ? foldPullRequestEventRows(rows) : withoutPullRequestEventRows(rows)
    )
  }, [showCiResultLines, structureMessages, turnKeys])
  return {
    messages: shown.messages,
    turnKeys: structure?.turnKeys ?? shown.turnKeys,
    structureMessages: structure?.messages
  }
}
