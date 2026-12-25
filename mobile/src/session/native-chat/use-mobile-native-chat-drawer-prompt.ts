import { createElement, Fragment, useState, type ReactNode } from 'react'
import type { AskPrompt } from '../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import { activeMobileNativeChatPrompt } from './input/prompts/use-mobile-prompt-typing-deferral'
import {
  MobileNativeChatPromptStrip,
  type MobileNativeChatCollapsedPrompt
} from './input/prompts/MobileNativeChatPromptStrip'
import type { MobileNativeChatSubagentsProp } from './transcript/rows/MobileNativeChatSubagentSheetHost'
import {
  useMobileNativeChatSubagentOpenValue,
  useMobileNativeChatSubagentViewProp
} from './transcript/rows/use-mobile-native-chat-subagent-sheet'
import type { MobileChatPermission } from './input/prompts/mobile-native-chat-permission'
import type { MobileChatQuestion } from './input/prompts/mobile-native-chat-question'

/** Whether the open subagent's drawer owns the card (or its folded strip) the chat would show, and whether the card may take focus. */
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
  collapsed: MobileNativeChatCollapsedPrompt | null
}): {
  inDrawer: boolean
  autoFocus: boolean
  /** The folded prompt's strip the chat draws; none while the drawer draws it. */
  chatStrip: MobileNativeChatCollapsedPrompt | null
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
    shown?.subagentId === subagents.openId
  // Adjusted during render so the card returning from the drawer never raises the keyboard over the chat.
  const [drawnId, setDrawnId] = useState<string | null>(null)
  const nextDrawnId = inDrawer ? activePromptId : drawnId === activePromptId ? drawnId : null
  if (nextDrawnId !== drawnId) {
    setDrawnId(nextDrawnId)
  }
  // Both strips name the prompt, so a Stop sent from one locks the other.
  const strip =
    collapsed && activePromptId !== null ? { ...collapsed, holdKey: activePromptId } : collapsed
  // An ask is always the main agent's; a permission or question names the subagent that raised it.
  const waiting = ask ? null : shown ? (shown.subagentId ?? null) : undefined
  return {
    inDrawer,
    chatStrip: inDrawer ? null : strip,
    autoFocus: activePromptId === null || drawnId !== activePromptId,
    forSheet: (card) => ({
      // The folded card stays mounted, as in the chat, and its strip is drawn under it, as on desktop.
      promptCard: inDrawer
        ? createElement(
            Fragment,
            null,
            card,
            strip ? createElement(MobileNativeChatPromptStrip, { prompt: strip }) : null
          )
        : null,
      waiting
    })
  }
}

/** The chat's subagent drawer: its rows, what a subagent row may open, and which prompt it owns. */
export function useMobileNativeChatSubagentDrawer(
  scope: Parameters<typeof useMobileNativeChatSubagentViewProp>[0],
  surfaceId: string,
  prompts: Omit<Parameters<typeof useMobileNativeChatDrawerPrompt>[0], 'subagents' | 'surfaceId'>
) {
  const subagents = useMobileNativeChatSubagentViewProp(scope)
  const openSubagent = useMobileNativeChatSubagentOpenValue(subagents)
  return {
    subagents,
    openSubagent,
    drawer: useMobileNativeChatDrawerPrompt({ subagents, surfaceId, ...prompts })
  }
}
