import React, { useMemo } from 'react'
import { INLINE_TEXT_SELECTION } from '../../../platform/text-selection/inline-text-selection'
import type * as Chat from '../../../../../src/shared/native-chat/native-chat-types'
import type { nativeChatWorkRunEntries } from '../../../../../src/shared/native-chat/transcript/folding/native-chat-work-run'
import { nativeChatReasoningDisclosureKey } from '../../../../../src/shared/native-chat/transcript/row-content/native-chat-reasoning-row'
import { MobileNativeChatGroupedThought } from './message-content/MobileNativeChatReasoningRow'
import type { Translate } from '../../../i18n/mobile-i18n'

/** A work run's thoughts, drawn beside the tool calls they came before or after. */
export function useMobileNativeChatRunAsides(
  run: ReturnType<typeof nativeChatWorkRunEntries> | null,
  options: {
    t: Translate
    fontScale: number
    live: boolean
    openReasoning: ReadonlySet<string> | undefined
    onToggleReasoning: ((key: string) => void) | undefined
    openSheet: (message: Chat.NativeChatMessage) => void
  }
) {
  const { t, fontScale, live, openReasoning, onToggleReasoning, openSheet } = options
  return useMemo(() => {
    if (!run) {
      return undefined
    }
    const thought = (thoughtMessage: Chat.NativeChatMessage): React.JSX.Element => (
      // Key by thought so later calls cannot remount it.
      <MobileNativeChatGroupedThought
        key={`thought:${thoughtMessage.id}`}
        t={t}
        message={thoughtMessage}
        fontScale={fontScale}
        live={live}
        expanded={openReasoning?.has(nativeChatReasoningDisclosureKey(thoughtMessage.id)) === true}
        onToggle={onToggleReasoning}
        onLongPress={INLINE_TEXT_SELECTION ? undefined : () => openSheet(thoughtMessage)}
      />
    )
    const before = new Map<Chat.NativeChatBlock, React.JSX.Element[]>()
    for (const [block, thoughts] of run.thoughtsBefore) {
      before.set(block, thoughts.map(thought))
    }
    return { before, after: run.thoughtsAfter.map(thought) }
  }, [run, t, fontScale, live, openReasoning, onToggleReasoning, openSheet])
}
