import StarterKit from '@tiptap/starter-kit'
import type { Extensions } from '@tiptap/react'
import { translate } from '@/i18n/i18n'
import { NativeChatAgentReference } from './native-chat-agent-reference'
import { nativeChatPromptPills } from './native-chat-prompt-document'
import { NativeChatSideChat } from './native-chat-side-chat-node'
import { NativeChatUnkernedRunDecorations } from './native-chat-unkerned-run-decorations'
import { NativeChatComposerMarkdownStyling } from './native-chat-composer-markdown-styling'
import { NativeChatHardBreakParagraphs } from './native-chat-hard-break-paragraphs'

/** The composer's plain-text schema (markdown is styled by decoration, never converted): paragraphs, hard breaks and the pills only Orca inserts. */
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
    NativeChatSideChat.configure({
      placeholder: () =>
        translate('components.native-chat.sideChat.placeholder', 'Ask a side question')
    }),
    NativeChatUnkernedRunDecorations,
    NativeChatComposerMarkdownStyling,
    NativeChatHardBreakParagraphs
  ]
}
