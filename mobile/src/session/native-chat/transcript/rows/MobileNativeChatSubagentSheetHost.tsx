import { useState } from 'react'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type {
  NativeChatMessage,
  NativeChatSubagentEntry
} from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import type { MobileChatPermission } from '../../input/prompts/mobile-native-chat-permission'
import type { MobileChatQuestion } from '../../input/prompts/mobile-native-chat-question'
import type { MobileStructuredBackgroundTasks } from '../../input/tasks/use-mobile-structured-background-tasks'
import type { MobileNativeChatSubagentSheetHistory } from './MobileNativeChatSubagentSheetList'
import { MobileNativeChatSubagentSheet } from './MobileNativeChatSubagentSheet'
import { useMobileNativeChatSubagentSheet } from './use-mobile-native-chat-subagent-sheet'

const EMPTY_ROWS = new Map<string, readonly NativeChatMessage[]>()
const EMPTY_ENTRIES = new Map<string, NativeChatSubagentEntry>()
const NO_CLOSE = (): void => {}

export type MobileNativeChatSubagentsProp = {
  rows: ReadonlyMap<string, readonly NativeChatMessage[]>
  entries: ReadonlyMap<string, NativeChatSubagentEntry>
  openId: string | null
  onOpen?: (agentId: string) => void
  onClose: () => void
  /** Gives the open subagent's Stop, as the agents strip's row for it. */
  backgroundTasks?: MobileStructuredBackgroundTasks | null
}

/** The prompt the session waits on that the open child produced, by its journal item's producer; null otherwise. */
export function mobileNativeChatSubagentWaitingPrompt(
  agentId: string | null,
  prompts: { permission?: MobileChatPermission | null; question?: MobileChatQuestion | null }
): { kind: 'permission' | 'question' } | null {
  if (agentId === null) {
    return null
  }
  if (prompts.permission?.subagentId === agentId) {
    return { kind: 'permission' }
  }
  if (prompts.question?.subagentId === agentId) {
    return { kind: 'question' }
  }
  return null
}

/** The chat's receipts and open prompts, which the sheet shows read-only and never answers. */
export type MobileNativeChatSubagentPrompts = {
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null
  actionablePromptIds: readonly string[] | undefined
  permission?: MobileChatPermission | null
  question?: MobileChatQuestion | null
}

/** The open subagent's sheet, or nothing when none is open or its rows haven't loaded. */
export function MobileNativeChatSubagentSheetHost({
  subagents,
  fontScale,
  prompts,
  history
}: {
  subagents?: MobileNativeChatSubagentsProp
  fontScale: number
  prompts: MobileNativeChatSubagentPrompts
  history?: MobileNativeChatSubagentSheetHistory
}): React.JSX.Element | null {
  const t = useMobileTranslation()
  const openId = subagents?.openId ?? null
  // The drawer slides away still showing the child it closed on; a new open swaps it at once.
  const [shownId, setShownId] = useState(openId)
  if (openId !== null && openId !== shownId) {
    setShownId(openId)
  }
  const sheet = useMobileNativeChatSubagentSheet({
    openId: shownId,
    rows: subagents?.rows ?? EMPTY_ROWS,
    entries: subagents?.entries ?? EMPTY_ENTRIES,
    onOpen: subagents?.onOpen,
    onClose: subagents?.onClose ?? NO_CLOSE
  })
  if (!sheet.agentId || !subagents) {
    return null
  }
  const entry = sheet.entry
  return (
    <MobileNativeChatSubagentSheet
      title={entry?.label ?? t('chat.subagentGroup.unnamed', 'Subagent')}
      messages={sheet.messages}
      fontScale={fontScale}
      entry={entry}
      chain={sheet.chain}
      entries={subagents.entries}
      available={sheet.available}
      receipts={prompts.receipts}
      actionablePromptIds={prompts.actionablePromptIds}
      waitingPrompt={mobileNativeChatSubagentWaitingPrompt(sheet.agentId, prompts)}
      backgroundTasks={subagents.backgroundTasks}
      visible={openId !== null}
      onClose={subagents.onClose}
      onAfterClose={() => setShownId(null)}
      onOpen={sheet.onOpenSheetAgent}
      history={history}
    />
  )
}
