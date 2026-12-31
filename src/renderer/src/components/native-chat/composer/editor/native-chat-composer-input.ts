import type { LinkedPromptSource } from '@/lib/workspace/creation/linked-prompt-source'
import type { AttachmentPoint } from './native-chat-prompt-text-position'
import { formatNativeChatFileReference } from '../../../../../../shared/native-chat/input/composer/agent-image-paste'
import {
  agentReferenceToken,
  type OrchestrationAgentReference
} from '../../../../../../shared/orchestration/mailbox/orchestration-agent-reference'
import type { HTMLAttributes, RefObject } from 'react'
import type { NativeChatPastedSkills } from '../pickers/use-native-chat-pasted-skills'
import type { NativeChatPickerItem } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-items'
import { applyPickerSuggestion } from '../../../../../../shared/native-chat/input/composer/native-chat-picker-triggers'
import { linkedSelectionText } from '../../paste/native-chat-pasted-links'
import { toLfPastedText } from '@/lib/clipboard/clipboard-line-endings'
import type { MarkdownTextEdit } from '../../../../../../shared/native-chat/input/composer/native-chat-markdown-line-edits'
import {
  matchMentionTrigger,
  mentionLead,
  replaceMentionRange
} from '../../../../../../shared/native-chat/input/composer/native-chat-composer-autocomplete'

export type AttachmentInsertion = {
  point: AttachmentPoint
  active: () => boolean
  dispose: () => void
  focusIfUnchanged: () => void
  besideText: (insert: () => void) => void
  reserve: () => AttachmentInsertion
  /** `staged`: the files upload on send, so their references stay exact with text against them. */
  insert: (paths: string[], placements?: AttachmentInsertion[], staged?: boolean) => boolean
  image: (id: string) => boolean
}

/** Text coordinates keep transport, attachments, and picker logic independent of the editor. */
export type NativeChatComposerInput = Pick<
  HTMLTextAreaElement,
  | 'value'
  | 'selectionStart'
  | 'selectionEnd'
  | 'disabled'
  | 'focus'
  | 'select'
  | 'setSelectionRange'
> & {
  positionFileDrop?: (event: DragEvent, cursor?: HTMLElement) => HTMLElement | undefined
  captureInsertion?: () => AttachmentInsertion | undefined
  /** Follows a surviving character through edits; null means it was replaced or deleted. */
  trackTextPosition?: (offset: number, onChange: (offset: number | null) => void) => () => void
  insertAgentReferences?: (references: OrchestrationAgentReference[]) => void
  contains?: (node: Node | null) => boolean
  scrollCaretIntoView?: () => void
  clearValueAndResetUndoHistory?: () => void
  /** Puts text in as written, undone on its own. */
  insertText?: (text: string) => void
  /** Puts clipboard text in as one paste: the skills it names become their pills. */
  insertPastedText?: (text: string) => void
  /** Replaces `from`..`to` with `lead`, the skill's pill and a space. */
  insertSkill?: (from: number, to: number, token: string, path?: string, lead?: string) => void
  /** Replaces `from`..`to` with `lead`, a picked mention's token and a space, a bot's token as its
   *  pill; an agent goes in as its own pill, whose text is the token. */
  insertMention?: (
    from: number,
    to: number,
    token: string,
    agent?: OrchestrationAgentReference,
    lead?: string
  ) => void
  /** Shows a draft-leading `/btw ` or `/side ` as the side-chat pill; its text stays the same. */
  pillSideChatCommand?: () => void
  /** Deletes every chip of one image, as when its thumbnail goes. */
  removeImageReferences?: (attachmentId: string) => void
  /** Inserts each file at the caret as a pill; its text stays the `@path` reference. */
  insertFileReferences?: (paths: string[], staged?: boolean) => void
  /** One user paste transaction; ordinary history retains the replaced rich selection. */
  stagePastedText?: (token: string) => void
  /** One undo step; false, changing nothing, when a range would cut into a pill. */
  applyTextEdit?: (edit: MarkdownTextEdit) => boolean
  /** True only for collapsed carets at the first/last visual line, including wraps. */
  isCaretOnVisualEdge?: (edge: 'start' | 'end') => boolean
}

export type NativeChatPromptEditorProps = Omit<
  HTMLAttributes<HTMLDivElement>,
  'onChange' | 'onSelect'
> & {
  scopeKey?: string
  positionTarget?: string
  /** The composer's thumbnail ids, in order, which number its image chips. */
  imageRow?: readonly string[]
  inputRef: RefObject<NativeChatComposerInput | null>
  /** The chat's skills, which a paste that names them puts in as pills; stable. */
  pastedSkills?: NativeChatPastedSkills
  isComposing?: () => boolean
  initialValue: string
  disabled: boolean
  placeholder: string
  /** This chat opens side chats: `/btw ` and `/side ` become the side-chat pill. */
  sideChat?: boolean
  /** The issue or PR a page's task is linked to, shown as a pill where the task names it. */
  linkedSource?: LinkedPromptSource | null
  onUnlinkSource?: () => void
  onChange: (input: NativeChatComposerInput) => void
  onSelect: (input: NativeChatComposerInput) => void
}

export function insertNativeChatPastedText(
  input: NativeChatComposerInput | null,
  text: string
): boolean {
  if (!input || input.disabled || !input.insertPastedText || !input.insertText) {
    return false
  }
  // A paste routed from a hidden terminal or a transcript click must leave the caret in the composer.
  input.focus()
  const pasted = toLfPastedText(text)
  const { selectionStart, selectionEnd } = input
  const linked =
    selectionStart !== null && selectionEnd !== null && selectionStart < selectionEnd
      ? linkedSelectionText(input.value.slice(selectionStart, selectionEnd), pasted)
      : null
  if (linked === null) {
    input.insertPastedText(pasted)
  } else {
    // The link's words are the draft's own, not skills the clipboard names.
    input.insertText(linked)
  }
  return true
}

/** Text and caret in one synchronous write, then focus, so the next native key lands after them. */
export function writeNativeChatComposerText(
  input: NativeChatComposerInput,
  text: string,
  caret: number
): void {
  input.value = text
  input.setSelectionRange(caret, caret)
  input.focus()
}

/** The draft past a picked command's name, which running the command must not delete. */
export function textAfterPickedCommand(
  input: NativeChatComposerInput | null,
  command: Extract<NativeChatPickerItem, { kind: 'command' }>
): string {
  if (!input) {
    return ''
  }
  const { value } = input
  // The caret can sit anywhere in the typed name (`/|comp`), which is still only the command.
  const typed = value.split(/\s/, 1)[0]
  const name = typed.slice(1).toLowerCase()
  if ([command.name, ...(command.aliases ?? [])].some((own) => own.toLowerCase().includes(name))) {
    return value.slice(typed.length)
  }
  const completed = applyPickerSuggestion(value, input.selectionStart ?? value.length, command)
  return completed.draft.slice(completed.caret)
}

/** What a picked `@` member puts in: its token (a bot's, a room's `@Name`), or an orchestration
 *  agent, which goes in as its pill with its reference as the text. */
export type NativeChatMentionToken = string | OrchestrationAgentReference

/** The draft after picking `path` under `@`. A member's token (a bot's, a room's `@Name`) goes in
 *  through the editor first, with the space that separates it from a preceding word, as its own
 *  undo step and over exactly the `@query` it replaces; the commit that follows then finds the
 *  text already in place. With no editor, the commit's write alone puts the token in, which still makes
 *  a bot's pill (mid-IME the editor takes nothing). A file's `@path` is left to that commit as
 *  plain text. */
export function applyNativeChatMention(
  input: NativeChatComposerInput | null,
  text: string,
  at: number,
  path: string,
  mention?: NativeChatMentionToken,
  /** Where the replaced text starts when it isn't the `@query` before the caret: a bot's chat,
   *  picked one level under it, whose filter may hold spaces the `@query` can't. */
  from?: number,
  mentionNameMatches?: (query: string) => boolean
): { draft: string; caret: number } {
  const agent = typeof mention === 'object' ? mention : undefined
  const token = typeof mention === 'object' ? agentReferenceToken(mention) : mention
  const start = from ?? matchMentionTrigger(text.slice(0, at), mentionNameMatches)?.start
  if (start === undefined) {
    return { draft: text, caret: at }
  }
  // A file goes in as its plain `@path`; a member's token through the editor.
  const result = replaceMentionRange(
    text,
    start,
    at,
    token ?? formatNativeChatFileReference(path),
    path
  )
  if (token && result.draft !== text) {
    input?.insertMention?.(start, result.replacedEnd, token, agent, mentionLead(text, start))
  }
  return result
}
