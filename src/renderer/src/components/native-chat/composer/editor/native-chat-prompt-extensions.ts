import StarterKit from '@tiptap/starter-kit'
import type { Extensions } from '@tiptap/react'
import { translate } from '@/i18n/i18n'
import { NativeChatAgentReference } from './native-chat-agent-reference'
import { nativeChatPromptPills } from './native-chat-prompt-document'
import { NativeChatSideChat } from './native-chat-side-chat-node'
import { NativeChatSource } from './native-chat-source-node'
import { NativeChatUnkernedRunDecorations } from './native-chat-unkerned-run-decorations'
import { NativeChatHardBreakParagraphs } from './native-chat-hard-break-paragraphs'
import { NativeChatImeCommitSelection } from './native-chat-ime-commit-selection'
import { NativeChatComposerMarkdown } from './markdown/native-chat-composer-markdown'
import { NativeChatComposerUndoGroups } from './markdown/native-chat-composer-undo-groups'
import { NativeChatComposerFormatKeys } from './markdown/native-chat-composer-format'

/** The composer's plain-text schema: paragraphs, hard breaks and the pills only Orca inserts;
 *  Markdown is styled over it, never parsed into it. */
export function nativeChatPromptExtensions(): Extensions {
  return [
    StarterKit.configure({
      paragraph: {
        HTMLAttributes: { dir: 'auto' }
      },
      blockquote: false,
      bold: false,
      bulletList: false,
      code: false,
      codeBlock: false,
      dropcursor: false,
      gapcursor: false,
      heading: false,
      horizontalRule: false,
      italic: false,
      link: false,
      listItem: false,
      orderedList: false,
      strike: false,
      underline: false,
      trailingNode: false
    }),
    NativeChatAgentReference,
    ...nativeChatPromptPills,
    NativeChatSource,
    NativeChatSideChat.configure({
      placeholder: () =>
        translate('components.native-chat.sideChat.placeholder', 'Ask a side question')
    }),
    NativeChatUnkernedRunDecorations,
    NativeChatHardBreakParagraphs,
    NativeChatImeCommitSelection,
    NativeChatComposerMarkdown,
    NativeChatComposerFormatKeys,
    NativeChatComposerUndoGroups
  ]
}
