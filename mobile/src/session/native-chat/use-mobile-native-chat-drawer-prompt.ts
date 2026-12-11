import { useState } from 'react'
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
}): { inDrawer: boolean; autoFocus: boolean } {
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
  return { inDrawer, autoFocus: activePromptId === null || drawnId !== activePromptId }
}
