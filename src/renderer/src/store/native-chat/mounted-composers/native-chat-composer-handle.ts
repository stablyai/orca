import type { OrchestrationAgentReference } from '../../../../../shared/orchestration/mailbox/orchestration-agent-reference'

/** What a mounted message box offers code that does not draw it. */
export type NativeChatComposerHandle = {
  resend?: (text: string, imagePaths?: string[]) => boolean
  insertAgentReferences: (references: OrchestrationAgentReference[]) => boolean
  isComposing?: () => boolean
  /** `caretAtEnd` puts the caret after text already in the box; `glow` flashes the box once. */
  focus: (options?: { caretAtEnd?: boolean; glow?: boolean }) => boolean
  /** Dictated text is spaced from the text around the caret. */
  insertTypedText: (text: string, options?: { dictated?: boolean }) => boolean
  /** Puts `text` in place of these offsets, with the caret after it. */
  replaceText?: (from: number, to: number, text: string) => void
  insertPastedText?: (text: string) => boolean
  /** Text from outside the chat at the caret, as typed, without its hidden characters. */
  insertAddedText?: (text: string) => boolean
  /** The skill the chat lists as `name` at the caret, as picking it from the menu does, once the
   *  chat has read its skills: `skill` for its pill, `text` for its typed name with the menu open
   *  when that read takes too long or lists several by that name, null (nothing added) when it
   *  lists none or `stillWanted` turned false meanwhile. */
  insertSkill?: (name: string, stillWanted: () => boolean) => Promise<'skill' | 'text' | null>
  /** Whether the input is there and enabled, so text given to it lands. */
  acceptsText: () => boolean
  /** Append text after a blank line and place the caret at its end; repeated additions stay separate; `glow` flashes the box once. */
  appendText: (text: string, options?: { glow?: boolean }) => void
  /** Routes pane-level paste events back to the composer field. */
  handlePasteEvent: (event: {
    clipboardData: DataTransfer | null
    preventDefault: () => void
    defaultPrevented: boolean
  }) => void
  /** Pastes clipboard content when no DOM paste event is available. */
  pasteFromClipboard: () => void
  /** Whether a node is inside the composer's own input, not merely the chat pane. */
  contains: (node: Node | null) => boolean
  /** Sends the draft as Enter would, for a send control outside the composer. */
  submit?: () => void
  /** Why notes can't go with the current draft now: this box is editing a queued message, is setting
   *  a goal (which takes no images), or Enter would run the draft as a command. Null when Enter would
   *  send it to the agent as a message. */
  notesBlocked?: () => 'unavailable' | 'images' | 'editing' | 'goal' | 'command' | null
  /** Attaches an image Orca drew as a chip, like a paste; resolves its attachment id. */
  attachGeneratedImage?: (
    image: Blob,
    generated?: NativeChatGeneratedImageBytes
  ) => Promise<string | null>
}

/** An image Orca drew, read ahead: its PNG bytes, and the file name it is saved under. */
export type NativeChatGeneratedImageBytes = { png?: Uint8Array; fileName?: string }
