import { useCallback, useMemo, type Dispatch, type SetStateAction } from 'react'
import { useNativeChatViewGuard } from '../../pane/ownership/native-chat-view-memory'
import { structuredAgentLabel } from '@/lib/agent-session/launch/structured-agent-session-launch-label'
import { selectedNativeChatChoice } from '#shared/native-chat/input/session-options/native-chat-session-option-labels'
import { translate } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import { mayHoldAgentReferences } from '#shared/orchestration/mailbox/orchestration-agent-reference'
import type { NativeChatPickerItem } from '#shared/native-chat/input/composer/native-chat-picker-items'
import type { SlashCommandSuggestion } from '#shared/native-chat/input/commands/native-chat-slash-commands'
import {
  isNativeChatSideChatCommand,
  nativeChatSideChatCommandToken,
  parseNativeChatSideChatDraft,
  withNativeChatSideChatCommands
} from '#shared/native-chat/input/commands/native-chat-side-chat-command'
import type { NativeChatStructuredComposerTransport } from '../submit/native-chat-structured-composer-transport'
import type { NativeChatComposerNotice } from '../controls/native-chat-composer-notice'
import { useDeferredPending } from '../../mcp/use-deferred-pending'
import type { NativeChatPickerState } from './use-native-chat-picker-state'
import { nativeChatPendingAttachmentSnapshot } from '@/store/native-chat/attachments/native-chat-pending-attachment-cache'
import { NATIVE_CHAT_PASTED_TEXT_TOKEN } from '@/store/native-chat/drafts/native-chat-pasted-text-reference'
import {
  clearNativeChatComposerDraftIfUnchanged,
  readNativeChatComposerDraft
} from '@/store/native-chat/drafts/native-chat-composer-draft-store'
import { structuredAgentSessionDraftScopeKey } from '@/store/native-chat/drafts/native-chat-draft-scope'
import { promptHasAttachmentReferences } from '../editor/native-chat-prompt-document'
import { promptHasAgentReferences } from './native-chat-agent-reference-send'

export function withNativeChatSideChatRows(
  commands: readonly SlashCommandSuggestion[],
  notReadyReason: string | null
): SlashCommandSuggestion[] {
  const side = translate(
    'components.native-chat.sideChat.description',
    'Ask a side question in a fork beside this chat'
  )
  return withNativeChatSideChatCommands(commands, {
    side,
    btw: side,
    argumentHint: translate('components.native-chat.sideChat.argumentHint', '<question>'),
    unavailableReason: notReadyReason
  })
}

type NativeChatSideChatCommand = {
  matchesDraft: (draft: string) => boolean
  /** The draft is a side question and a fork from this chat is opening: Send waits on it. */
  opening: (draft: string) => boolean
  /** The draft is the side question whose Send is opening that fork: Send shows it going out. */
  sent: (draft: string) => boolean
  /** Starts a side chat for a `/side` or `/btw` draft; false means the draft is not Orca's. */
  consume: (draft: string) => boolean
  /** Choosing the row completes `/btw ` for the question; only Send runs it. */
  interceptPick: <TItem extends NativeChatPickerItem>(
    pick: (item: TItem) => void
  ) => (item: TItem) => void
}

/** The composer's notices, and one saying a fork is opening while a side question waits on it. */
export function useNativeChatSideChatNotices(
  notices: readonly NativeChatComposerNotice[],
  opening: boolean
): readonly NativeChatComposerNotice[] {
  const t = useTranslate()
  const shown = useDeferredPending(opening) && opening
  return useMemo(
    () =>
      shown
        ? [
            ...notices,
            {
              key: 'side-chat-opening',
              kind: 'progress',
              text: t('components.native-chat.fork.pending', 'Forking this chat…')
            }
          ]
        : notices,
    [notices, shown, t]
  )
}

/** In a structured chat that can fork, `/btw question` asks it in a fork beside the chat and never
 *  reaches the agent. The draft stays until the question went out. */
export function useNativeChatSideChatCommand(args: {
  structuredTransport:
    | Pick<
        NativeChatStructuredComposerTransport,
        | 'sessionId'
        | 'onError'
        | 'capturePresentation'
        | 'sideChat'
        | 'harnessSwitch'
        | 'optionSnapshot'
      >
    | undefined
  picker: Pick<NativeChatPickerState, 'isPickedSkill' | 'completeItem'> & {
    autocomplete: { mode: string; dispatchable?: boolean }
  }
  editor: { setCaret: Dispatch<SetStateAction<number>> }
}): NativeChatSideChatCommand {
  const { structuredTransport } = args
  const { autocomplete, isPickedSkill, completeItem } = args.picker
  const { setCaret } = args.editor
  const sideChat = structuredTransport?.sideChat
  const matchesDraft = useCallback(
    (draft: string) =>
      sideChat !== undefined &&
      nativeChatSideChatCommandToken(draft) !== null &&
      !isPickedSkill(draft),
    [isPickedSkill, sideChat]
  )
  const opening = useCallback(
    (draft: string) => sideChat?.opening === true && matchesDraft(draft),
    [matchesDraft, sideChat]
  )
  // The draft whose Send started the opening fork; a later side draft only waits on it. Kept with
  // the chat tab, like the fork's own pending guard, so a view released mid-fork returns with it.
  const [sentDraft, setSentDraft] = useNativeChatViewGuard<{ draft: string } | null>(
    'side-chat-sent',
    null
  )
  const sent = useCallback(
    (draft: string) => opening(draft) && sentDraft?.draft === draft,
    [opening, sentDraft]
  )
  const consume = useCallback(
    (draft: string): boolean => {
      const command = parseNativeChatSideChatDraft(draft)
      if (!structuredTransport || !sideChat || !command || isPickedSkill(draft)) {
        return false
      }
      // The composer already says the fork is opening; a repeat Send is no error.
      if (sideChat.opening) {
        return true
      }
      const { onError, sessionId, harnessSwitch } = structuredTransport
      const draftScopeKey = structuredAgentSessionDraftScopeKey(sessionId)
      const submitted = readNativeChatComposerDraft(draftScopeKey)
      if (
        submitted.images.length > 0 ||
        nativeChatPendingAttachmentSnapshot(draftScopeKey).length > 0 ||
        promptHasAttachmentReferences(submitted.document) ||
        NATIVE_CHAT_PASTED_TEXT_TOKEN.test(draft) ||
        (mayHoldAgentReferences(draft) && promptHasAgentReferences(submitted.document))
      ) {
        onError(
          translate(
            'components.native-chat.sideChat.textOnly',
            'Side chats take text only. Remove attachments, then send it again.'
          )
        )
        return true
      }
      if (command.question && harnessSwitch?.pickedTargetSelection) {
        const agent = structuredAgentLabel(harnessSwitch.activeAgent)
        const model = structuredTransport.optionSnapshot.find((row) => row.id === 'model')
        // A fork inherits the saved model, not a fallback running in the parent.
        const label =
          model && model.valueSource !== 'unknown'
            ? selectedNativeChatChoice(model)?.label
            : undefined
        onError(
          translate(
            'components.native-chat.sideChat.pendingSwitch',
            'Side chats use {{target}}. Switch back or send a regular message to change agents first.',
            { target: label ? `${agent} (${label})` : agent }
          )
        )
        return true
      }
      const isCurrent = structuredTransport.capturePresentation()
      // A Send refused now (no reply to fork yet) never marks the draft as the one going out.
      const own = sideChat.notReadyReason === null ? { draft } : null
      if (own) {
        setSentDraft(own)
      }
      void sideChat.open(command.question).then((result) => {
        if (own) {
          setSentDraft((current) => (current === own ? null : current))
        }
        if ('refused' in result) {
          if (isCurrent()) {
            onError(result.refused)
          }
          return
        }
        if (
          result.started &&
          clearNativeChatComposerDraftIfUnchanged(draftScopeKey, submitted) &&
          isCurrent()
        ) {
          onError(null)
          setCaret(0)
        }
      })
      return true
    },
    [isPickedSkill, setCaret, setSentDraft, sideChat, structuredTransport]
  )
  // Completing the row keeps the rest of the draft and ends a same-named skill's claim on it.
  const interceptPick = useCallback(
    <TItem extends NativeChatPickerItem>(pick: (item: TItem) => void) =>
      (item: TItem) => {
        const leading = autocomplete.mode === 'slash' && autocomplete.dispatchable === true
        const name = item.kind === 'command' && item.orcaOwned ? item.name : null
        if (leading && sideChat && isNativeChatSideChatCommand(name)) {
          // An unavailable row says why; picking it does nothing.
          if (sideChat.notReadyReason === null) {
            completeItem(item)
          }
        } else {
          pick(item)
        }
      },
    [autocomplete, completeItem, sideChat]
  )
  return { matchesDraft, opening, sent, consume, interceptPick }
}
