import type { RefObject } from 'react'
import type { NativeChatComposerControl } from '../controls/NativeChatComposerToolbar'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import {
  NativeChatMarkdownToolbarGroup,
  type NativeChatMarkdownToolbarGroupId
} from './NativeChatMarkdownToolbar'

// Every other composer control has a priority of 0 or more, so formatting folds into the menu first.
const GROUPS: readonly { group: NativeChatMarkdownToolbarGroupId; priority: number }[] = [
  { group: 'text', priority: -2 },
  { group: 'lists', priority: -4 },
  { group: 'blocks', priority: -3 },
  { group: 'insert', priority: -1 }
]

/** Formatting groups for the composer's bottom row; a narrow composer folds them one at a time. */
export function nativeChatMarkdownControls(
  inputRef: RefObject<NativeChatComposerInput | null>,
  disabled: boolean
): NativeChatComposerControl[] {
  return GROUPS.map(({ group, priority }) => ({
    id: `markdown-${group}`,
    priority,
    content: (
      <NativeChatMarkdownToolbarGroup
        group={group}
        inputRef={inputRef}
        disabled={disabled}
        divided
      />
    ),
    overflow: (close) => (
      <NativeChatMarkdownToolbarGroup
        group={group}
        inputRef={inputRef}
        disabled={disabled}
        onApplied={close}
      />
    )
  }))
}
