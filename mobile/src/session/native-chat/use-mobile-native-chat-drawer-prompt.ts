import { useState, type ReactNode } from 'react'
import type { AskPrompt } from '../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import { activeMobileNativeChatPrompt } from './input/prompts/use-mobile-prompt-typing-deferral'
import type { MobileNativeChatSubagentsProp } from './transcript/rows/MobileNativeChatSubagentSheetHost'
import type { MobileChatPermission } from './input/prompts/mobile-native-chat-permission'
import type { MobileChatQuestion } from './input/prompts/mobile-native-chat-question'

/** Whether the open subagent's drawer owns the card the chat would show, and whether the card may take focus. */
export function useMobileNativeChatDrawerPrompt({
  subagents,
  surfaceId,
  ask,
  askKey,
  promptKey,
  permission,
  question,
  collapsed
}: {
  subagents?: MobileNativeChatSubagentsProp
  surfaceId: string
  ask?: AskPrompt | null
  askKey?: string | null
  promptKey?: string | null
  permission?: MobileChatPermission | null
  question?: MobileChatQuestion | null
  collapsed: boolean
}): {
  inDrawer: boolean
  autoFocus: boolean
  /** What the drawer draws: the card while it belongs there, and whose prompt waits. */
  forSheet: (card: ReactNode) => { promptCard: ReactNode; waiting: string | null | undefined }
} {
  const activePromptId =
    activeMobileNativeChatPrompt({ surfaceId, ask, askKey, permission, promptKey, question })?.id ??
    null
  const shown = ask ? null : (permission ?? question)
  const inDrawer =
    subagents?.openId != null &&
    subagents.rows.has(subagents.openId) &&
    !collapsed &&
    shown?.subagentId === subagents.openId
  // Adjusted during render so the card returning from the drawer never raises the keyboard over the chat.
  const [drawnId, setDrawnId] = useState<string | null>(null)
  const nextDrawnId = inDrawer ? activePromptId : drawnId === activePromptId ? drawnId : null
  if (nextDrawnId !== drawnId) {
    setDrawnId(nextDrawnId)
  }
  // An ask is always the main agent's; a permission or question names the subagent that raised it.
  const waiting = ask ? null : shown ? (shown.subagentId ?? null) : undefined
  return {
    inDrawer,
    autoFocus: activePromptId === null || drawnId !== activePromptId,
    forSheet: (card) => ({ promptCard: inDrawer ? card : null, waiting })
  }
}
