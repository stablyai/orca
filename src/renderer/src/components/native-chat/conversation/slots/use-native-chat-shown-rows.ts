import { useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { nativeChatShowsCiResultLines } from '../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { useNativeChatHostSetupView } from '../../host-access/native-chat-host-setup'
import { withoutLeftOutRows } from '../../../../../../shared/native-chat/transcript/notices/native-chat-pull-request-event'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import { withJoinedRestartRows } from './native-chat-joined-restart-rows'
import type { NativeChatTurnRows } from './use-native-chat-turn-membership'

/** The rows the transcript draws (CI result lines leave it unless shown, as do passed refusals), their turns,
 *  and the same rows as of their last change other than a streaming reply's text. */
export function useNativeChatShownRows(turnRows: NativeChatTurnRows): {
  messages: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  structureMessages: readonly NativeChatMessage[] | undefined
} {
  const showCiResultLines = useAppStoreKey('settings', (settings) =>
    nativeChatShowsCiResultLines(settings)
  )
  const refusedRows = useNativeChatHostSetupView()?.refusedModels?.hiddenRows
  const ids = refusedRows?.size ? refusedRows : undefined
  const out = useMemo(
    () => (showCiResultLines && !ids ? null : { ciResultLines: !showCiResultLines, ids }),
    [showCiResultLines, ids]
  )
  const shown = useMemo(
    () => withJoinedRestartRows(out ? withoutLeftOutRows(turnRows, out) : turnRows),
    [out, turnRows]
  )
  const { structureMessages, turnKeys } = turnRows
  // Built from the saved rows, so it and the turns it pairs with hold while a reply streams.
  const structure = useMemo(() => {
    if (!structureMessages) {
      return undefined
    }
    const rows = { messages: structureMessages, turnKeys }
    return withJoinedRestartRows(out ? withoutLeftOutRows(rows, out) : rows)
  }, [out, structureMessages, turnKeys])
  return {
    messages: shown.messages,
    turnKeys: structure?.turnKeys ?? shown.turnKeys,
    structureMessages: structure?.messages
  }
}
