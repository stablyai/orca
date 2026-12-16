import { useMemo, useState } from 'react'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type {
  NativeChatMessage,
  NativeChatSubagentEntry
} from '../../../../../../src/shared/native-chat/native-chat-types'
import type { NativeChatResolvedPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-resolution-receipt'
import type { MobileStructuredBackgroundTasks } from '../../input/tasks/use-mobile-structured-background-tasks'
import type { MobileNativeChatSubagentSheetHistory } from './MobileNativeChatSubagentSheetList'
import { MobileNativeChatSubagentSheet } from './MobileNativeChatSubagentSheet'
import {
  useMobileNativeChatSubagentPrompt,
  useMobileNativeChatSubagentSheet
} from './use-mobile-native-chat-subagent-sheet'
import { nativeChatSubagentSwitcherItems } from '../../../../../../src/shared/native-chat/transcript/subagents/native-chat-subagent-switcher-items'
import { mobileNativeChatSubagentChain } from '../projection/mobile-native-chat-subagent-scope'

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

/** The chat's receipts and open prompts, which the sheet shows read-only and never answers. */
export type MobileNativeChatSubagentPrompts = {
  receipts: ReadonlyMap<string, NativeChatResolvedPrompt> | null
  actionablePromptIds: readonly string[] | undefined
  /** The shown child's own prompt card, drawn at the bottom of the drawer while it is open. */
  promptCard?: React.ReactNode
  /** Whose prompt waits on the person, as desktop's sheet host: undefined none, null the main agent. */
  waiting?: string | null
}

/** The open subagent's sheet, or nothing when none is open or its rows haven't loaded. */
export function MobileNativeChatSubagentSheetHost({
  subagents,
  conversation,
  fontScale,
  prompts,
  history
}: {
  subagents?: MobileNativeChatSubagentsProp
  /** The chat's own rows, which hold the spawn call that gave the open subagent its task. */
  conversation?: readonly NativeChatMessage[]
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
  const prompt = useMobileNativeChatSubagentPrompt(sheet.agentId, conversation, subagents?.rows)
  const unnamed = t('chat.subagentGroup.unnamed', 'Subagent')
  const rows = subagents?.rows
  const switcher = useMemo(
    () =>
      nativeChatSubagentSwitcherItems(
        subagents?.entries ?? EMPTY_ENTRIES,
        sheet.available,
        (agentId) => mobileNativeChatSubagentChain(agentId, rows ?? EMPTY_ROWS),
        unnamed
      ),
    [subagents?.entries, rows, sheet.available, unnamed]
  )
  if (!sheet.agentId || !subagents) {
    return null
  }
  // The menu's label, which tells repeated names apart, as desktop's header does.
  const labelOf = (id: string): string =>
    switcher.find((item) => item.id === id)?.label ?? subagents.entries.get(id)?.label ?? unnamed
  const entry = sheet.entry
  // As desktop's line: another agent's prompt waits; Show closes to the main agent or swaps to a subagent the drawer holds.
  const waiting = prompts.waiting
  let waitingLine: { label: string | null; onShow?: () => void } | null = null
  if (waiting !== undefined && waiting !== sheet.agentId) {
    waitingLine =
      waiting === null
        ? { label: null, onShow: subagents.onClose }
        : {
            label: labelOf(waiting),
            onShow: sheet.available.has(waiting) ? () => sheet.onOpenSheetAgent(waiting) : undefined
          }
  }
  return (
    <MobileNativeChatSubagentSheet
      title={labelOf(sheet.agentId)}
      messages={sheet.messages}
      fontScale={fontScale}
      entry={entry}
      chain={sheet.chain}
      entries={subagents.entries}
      switcher={switcher}
      available={sheet.available}
      receipts={prompts.receipts}
      actionablePromptIds={prompts.actionablePromptIds}
      promptCard={prompts.promptCard}
      prompt={prompt}
      needsYou={waiting === sheet.agentId}
      waitingLine={waitingLine}
      backgroundTasks={subagents.backgroundTasks}
      visible={openId !== null}
      onClose={subagents.onClose}
      onAfterClose={() => setShownId(null)}
      onOpen={sheet.onOpenSheetAgent}
      history={history}
    />
  )
}
