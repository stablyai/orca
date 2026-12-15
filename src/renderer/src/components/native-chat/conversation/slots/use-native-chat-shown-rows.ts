import { useTranslate } from '@/i18n/use-translate'
import {
  briefNativeChatRows,
  briefNativeChatActivity
} from '../../../../../../shared/native-chat/transcript/row-content/native-chat-brief-activity'
import { useCallback, useMemo } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { nativeChatShowsCiResultLines } from '../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import { withoutPullRequestEventRows } from '../../../../../../shared/native-chat/transcript/notices/native-chat-pull-request-event'
import type { NativeChatMessage } from '../../../../../../shared/native-chat/native-chat-types'
import type { NativeChatTurnRows } from './use-native-chat-turn-membership'

/** The rows the transcript draws (CI result lines leave it entirely unless shown), their turns,
 *  and the same rows as of their last change other than a streaming reply's text. */
export function useNativeChatShownRows(
  turnRows: NativeChatTurnRows,
  working: boolean,
  receipts: ReadonlyMap<string, unknown>,
  providerActivity?: string | null
): {
  messages: readonly NativeChatMessage[]
  turnKeys: readonly (string | undefined)[]
  line: { brief: boolean; activityText?: string | null }
  structureMessages: readonly NativeChatMessage[] | undefined
} {
  const t = useTranslate()
  const brief =
    useAppStoreKey(
      'settings',
      (settings) => settings?.nativeChatAppearance?.briefActivity === true
    ) && working
  const showCiResultLines = useAppStoreKey('settings', (settings) =>
    nativeChatShowsCiResultLines(settings)
  )
  const { liveTurnKey, unresolvedRowIds } = turnRows
  const project = useCallback(
    (rows: Pick<NativeChatTurnRows, 'messages' | 'turnKeys'>) => {
      const shown = showCiResultLines ? rows : withoutPullRequestEventRows(rows)
      return brief
        ? briefNativeChatRows(shown, liveTurnKey, unresolvedRowIds, receipts)
        : { ...shown, activity: undefined, update: undefined }
    },
    [brief, liveTurnKey, receipts, showCiResultLines, unresolvedRowIds]
  )
  const shown = useMemo(() => project(turnRows), [project, turnRows])
  const { structureMessages, turnKeys } = turnRows
  // Built from the saved rows, so it and the turns it pairs with hold while a reply streams.
  const structure = useMemo(
    () => structureMessages && project({ messages: structureMessages, turnKeys }),
    [project, structureMessages, turnKeys]
  )
  return {
    messages: shown.messages,
    line: {
      brief,
      activityText: brief
        ? (shown.update ??
          briefNativeChatActivity(providerActivity, t) ??
          briefNativeChatActivity(shown.activity, t))
        : providerActivity
    },
    turnKeys: structure?.turnKeys ?? shown.turnKeys,
    structureMessages: structure?.messages
  }
}
