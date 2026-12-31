import { mentionLead } from '#shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type { RefObject } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { errorMessage } from '#shared/errors/error-message'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import {
  conversationReferenceToken,
  type ConversationReferenceCreate
} from '#shared/conversation-reference'
import type {
  AttachmentInsertion,
  NativeChatComposerInput
} from './composer/editor/native-chat-composer-input'
import { insertNativeChatComposerDraftText } from '@/store/native-chat/drafts/native-chat-composer-draft-insertion'
import {
  beginConversationReference,
  isConversationReferencePending
} from '@/store/native-chat/drafts/native-chat-pending-conversation-references'
import { resolveNativeChatComposerDraftOwner } from '@/store/native-chat/drafts/native-chat-composer-draft-memory'
import { nativeChatComposerDraftWriteSettled } from '@/store/native-chat/drafts/native-chat-composer-draft-persistence'
import { focusedNativeChatRoot } from './composer/focus/use-native-chat-root-input-routing'

/** A composer a conversation reference can land in, read live so a late answer sees what changed. */
export type ConversationReferenceComposer = {
  readonly scope: () => string
  readonly input: RefObject<NativeChatComposerInput | null>
  /** The composer's box, which tells whether it is on screen and which chat holds it. */
  readonly element: () => HTMLElement | null
  /** The paired server the chat runs on; undefined for a chat this desktop runs. */
  readonly environmentId: () => string | undefined
  readonly disabled: () => boolean
  readonly composing: () => boolean
}

const composers = new Set<ConversationReferenceComposer>()
export function registerConversationReferenceComposer(
  composer: ConversationReferenceComposer
): () => void {
  composers.add(composer)
  return () => {
    composers.delete(composer)
  }
}

function shownOnScreen(composer: ConversationReferenceComposer): boolean {
  const element = composer.element()
  return element !== null && element.isConnected && !element.closest('[inert], [hidden]')
}

type FocusedComposer =
  | { composer: ConversationReferenceComposer }
  | { refusal: 'none' | 'ambiguous' | 'unavailable' }

function visibleStartPage(): HTMLElement | null {
  for (const page of document.querySelectorAll<HTMLElement>('[data-start-page]:not([hidden])')) {
    if (!page.closest('[inert], [hidden]')) {
      return page
    }
  }
  return null
}

function composersWithin(root: Element): ConversationReferenceComposer[] {
  return [...composers].filter((composer) => {
    const element = composer.element()
    return element !== null && root.contains(element) && shownOnScreen(composer)
  })
}

/** The composer of the chat visible in the focused group; never a guess between two. */
export function focusedConversationReferenceComposer(): FocusedComposer {
  const startPage = visibleStartPage()
  if (startPage) {
    const shown = composersWithin(startPage)
    if (shown.length === 1) {
      return { composer: shown[0]! }
    }
    return { refusal: shown.length === 0 ? 'unavailable' : 'ambiguous' }
  }
  const root = focusedNativeChatRoot()
  if (root === null || root === 'ambiguous') {
    return { refusal: root ?? 'none' }
  }
  const shown = composersWithin(root)
  if (shown.length === 1) {
    return { composer: shown[0]! }
  }
  return { refusal: shown.length === 0 ? 'unavailable' : 'ambiguous' }
}

function refusesSourceHost(
  source: ConversationReferenceCreate,
  environmentId: string | undefined
): boolean {
  return environmentId ? source.executionHostId !== toRuntimeExecutionHostId(environmentId) : false
}

function reportDifferentHost(): void {
  toast.error(
    translate(
      'components.native-chat.conversationReference.differentHost',
      'This agent cannot reach the conversation on its source host. Open the chat on that host to reference it.'
    )
  )
}

function reportError(error: unknown): void {
  toast.error(errorMessage(error))
}

/**
 * Creates the reference and puts its pill at the caret of the editor captured now. Once the answer
 * lands, an editor that was replaced, hidden, disabled or mid-composition gets nothing; the token
 * goes to the captured draft instead, so it never lands in another chat's message.
 */
export function addConversationReferenceToComposer(
  composer: ConversationReferenceComposer,
  source: ConversationReferenceCreate,
  query?: string
): Promise<void> {
  if (composer.disabled() || composer.composing()) {
    toast.error(
      translate(
        'components.native-chat.conversationReference.composerUnavailable',
        'The open chat cannot take a message right now.'
      )
    )
    return Promise.resolve()
  }
  const environmentId = composer.environmentId()
  if (refusesSourceHost(source, environmentId)) {
    reportDifferentHost()
    return Promise.resolve()
  }
  const scope = composer.scope()
  const owner = resolveNativeChatComposerDraftOwner(scope)
  const input = composer.input.current
  const before = query === undefined ? undefined : input?.value
  const insertion = input?.captureInsertion?.()
  const initialSelection = input ? { start: input.selectionStart, end: input.selectionEnd } : null
  const target = beginConversationReference(scope)
  return window.api.aiVault
    .createConversationReference(source)
    .then(async (reference) => {
      const token = `${conversationReferenceToken(reference)} `
      if (!target.active) {
        return
      }
      const current = resolveNativeChatComposerDraftOwner(target.scope)
      if (
        owner &&
        current &&
        (owner.workspaceId !== current.workspaceId ||
          owner.executionHostId !== current.executionHostId ||
          (owner.panePtyId && current.panePtyId && owner.panePtyId !== current.panePtyId))
      ) {
        reportDifferentHost()
        return
      }
      const editor = composer.input.current
      const sameEditor =
        target.scope === scope && editor !== null && editor === input && composer.scope() === scope
      if (sameEditor && composer.environmentId() !== environmentId) {
        reportDifferentHost()
        return
      }
      const element = composer.element()
      const startPage = visibleStartPage()
      const root = element?.closest('[data-native-chat-root="true"]') ?? null
      const inStartPage = startPage !== null && element !== null && startPage.contains(element)
      const focusedRoot = startPage ? null : focusedNativeChatRoot()
      const stillFocused =
        inStartPage || (root === null ? focusedRoot === null : focusedRoot === root)
      const onScreen = sameEditor && shownOnScreen(composer)
      if (
        onScreen &&
        (stillFocused || insertion?.text) &&
        !composer.disabled() &&
        !composer.composing() &&
        insertReference(editor, token, query, before, initialSelection, insertion)
      ) {
        await nativeChatComposerDraftWriteSettled(target.scope)
        return
      }
      insertNativeChatComposerDraftText(target.scope, token, {
        draftOnly: true,
        owner: current ?? owner
      })
      const durable = await nativeChatComposerDraftWriteSettled(target.scope)
      if (!durable) {
        toast.error(
          translate(
            'components.native-chat.conversationReference.draftSaveFailed',
            'The conversation reference could not be saved to the target draft.'
          )
        )
      } else if (!onScreen || !stillFocused) {
        toast.success(
          translate(
            'components.native-chat.conversationReference.addedToDraft',
            'The conversation reference was added to the draft of the chat it was meant for.'
          )
        )
      }
    })
    .catch(reportError)
    .finally(() => {
      insertion?.dispose()
      target.finish()
    })
}

/** A menu's Reference conversation: goes to the chat visible in the focused group, or nowhere. */
export function referenceConversationInFocusedChat(
  source: ConversationReferenceCreate | null
): Promise<void> {
  if (!source) {
    toast.error(
      translate(
        'components.native-chat.conversationReference.unavailable',
        'This conversation cannot be referenced.'
      )
    )
    return Promise.resolve()
  }
  const focused = focusedConversationReferenceComposer()
  if ('refusal' in focused) {
    toast.error(
      focused.refusal === 'none'
        ? translate(
            'components.native-chat.conversationReference.noComposer',
            'Open a chat to reference this conversation in its message box.'
          )
        : focused.refusal === 'ambiguous'
          ? translate(
              'components.native-chat.conversationReference.ambiguousComposer',
              'Click the message box of the chat to reference this conversation in, then try again.'
            )
          : translate(
              'components.native-chat.conversationReference.composerUnavailable',
              'The open chat cannot take a message right now.'
            )
    )
    return Promise.resolve()
  }
  const { composer } = focused
  return addConversationReferenceToComposer(composer, source)
}

export function copyConversationReference(source: ConversationReferenceCreate): Promise<void> {
  return window.api.aiVault
    .createConversationReference(source)
    .then((reference) =>
      window.api.ui.writeTerminalClipboardText(conversationReferenceToken(reference))
    )
    .catch(reportError)
}

export function pickConversationMention(
  input: RefObject<NativeChatComposerInput | null>,
  source: ConversationReferenceCreate,
  query: string
): void {
  const target = [...composers].find((c) => c.input === input)
  if (
    !target ||
    target.composing() ||
    target.disabled() ||
    isConversationReferencePending(target.scope())
  ) {
    return
  }
  void addConversationReferenceToComposer(target, source, query)
}

function insertReference(
  editor: NativeChatComposerInput,
  token: string,
  query: string | undefined,
  before: string | undefined,
  initialSelection: { start: number | null; end: number | null } | null,
  insertion: AttachmentInsertion | undefined
): boolean {
  const end = initialSelection?.end
  if (
    query !== undefined &&
    end != null &&
    initialSelection?.start === end &&
    editor.value === before &&
    editor.selectionStart === end &&
    editor.selectionEnd === end &&
    editor.insertMention &&
    before.slice(0, end).endsWith(`@${query}`)
  ) {
    const from = end - query.length - 1
    editor.insertMention(
      from,
      before.startsWith(' ', end) ? end + 1 : end,
      token.trimEnd(),
      undefined,
      mentionLead(before, from)
    )
    return true
  }
  if (insertion?.text && insertion.active() && insertion.text(token)) {
    return true
  }
  if (!insertion?.text && editor.insertText) {
    const start = editor.selectionStart
    const end = editor.selectionEnd
    if (start !== null && end !== null && start !== end) {
      const original = initialSelection?.start
      const at =
        original != null && original === initialSelection?.end && original <= start
          ? original
          : editor.value.length
      editor.setSelectionRange(at, at)
      editor.insertText(token)
      const shift = at <= start ? token.length : 0
      editor.setSelectionRange(start + shift, end + shift)
    } else {
      editor.insertText(token)
    }
    return true
  }

  return false
}
