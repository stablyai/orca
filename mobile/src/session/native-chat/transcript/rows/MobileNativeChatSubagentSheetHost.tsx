import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type {
  NativeChatMessage,
  NativeChatSubagentEntry
} from '../../../../../../src/shared/native-chat/native-chat-types'
import { MobileNativeChatSubagentSheet } from './MobileNativeChatSubagentSheet'
import { useMobileNativeChatSubagentSheet } from './use-mobile-native-chat-subagent-sheet'

const EMPTY_ROWS = new Map<string, readonly NativeChatMessage[]>()
const EMPTY_ENTRIES = new Map<string, NativeChatSubagentEntry>()

export type MobileNativeChatSubagentsProp = {
  rows: ReadonlyMap<string, readonly NativeChatMessage[]>
  entries: ReadonlyMap<string, NativeChatSubagentEntry>
  openId: string | null
  onOpen?: (agentId: string) => void
  onClose: () => void
}

/** The open subagent's sheet, or nothing when none is open or its rows haven't loaded. */
export function MobileNativeChatSubagentSheetHost({
  subagents,
  allMessages,
  fontScale
}: {
  subagents?: MobileNativeChatSubagentsProp
  allMessages: readonly NativeChatMessage[]
  fontScale: number
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const sheet = useMobileNativeChatSubagentSheet({
    openId: subagents?.openId ?? null,
    rows: subagents?.rows ?? EMPTY_ROWS,
    entries: subagents?.entries ?? EMPTY_ENTRIES,
    allMessages,
    onOpen: subagents?.onOpen,
    onClose: () => subagents?.onClose()
  })
  if (!sheet.agentId || !subagents) {
    return null
  }
  const entry = sheet.entry
  return (
    <MobileNativeChatSubagentSheet
      title={entry?.label ?? t('chat.subagentGroup.unnamed', 'Subagent')}
      subtitle={
        entry
          ? [entry.agentType, entry.model, entry.effort].filter(Boolean).join(' · ') || undefined
          : undefined
      }
      messages={subagents.rows.get(sheet.agentId) ?? []}
      fontScale={fontScale}
      entry={entry}
      chain={sheet.chain}
      entries={subagents.entries}
      available={sheet.available}
      onClose={() => subagents.onClose()}
      onOpen={sheet.onOpenSheetAgent}
    />
  )
}
