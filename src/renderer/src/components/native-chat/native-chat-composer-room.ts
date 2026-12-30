import { matchMentionTrigger } from '#shared/native-chat/input/composer/native-chat-composer-autocomplete'
import type {
  NativeChatComposerInput,
  NativeChatMentionToken
} from './composer/editor/native-chat-composer-input'
import { useConversationMentions } from './composer/pickers/use-conversation-mentions'
import { pickConversationMention } from './conversation-reference-insertion'
import { aiVaultConversationReference } from '@/lib/ai-vault-conversation-reference'
import {
  useCallback,
  useContext,
  useEffect,
  useMemo,
  type RefObject,
  type ContextType,
  type Dispatch,
  type KeyboardEvent,
  type SetStateAction
} from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  nativeChatRoomNameMatches,
  rankNativeChatRoomMembers
} from '#shared/native-chat/input/native-chat-room-mentions'
import {
  nativeChatMentionValue,
  type NativeChatComposerRoom
} from './composer/native-chat-composer-types'
import type { NativeChatComposerNotice } from './composer/controls/native-chat-composer-notice'
import { useBotChatPillChecks } from './native-chat-mention-chats'
import { botGroupMentionToken } from '#shared/bots/groups/bot-group-reply-address'
import type { ComposerAutocomplete } from '#shared/native-chat/input/composer/native-chat-composer-autocomplete'
// The composer pane provides the room it reads here.
export { NativeChatRoomContext } from './native-chat-room-context'
import {
  type NativeChatRoomContext,
  NativeChatBotChatPickerContext,
  NativeChatBotChatRoomContext
} from './native-chat-room-context'
import {
  recordNativeChatRecentMention,
  useNativeChatRecentMentions
} from './native-chat-recent-mentions'
import {
  useNativeChatMentionFiles,
  type NativeChatMentionFiles
} from './composer/pickers/use-native-chat-mention-files'
import { useNativeChatMentionChatDrill } from './composer/pickers/use-native-chat-mention-chat-drill'
import { useNativeChatPreferredSuggestion } from './composer/pickers/use-native-chat-preferred-suggestion'
import { nativeChatMentionChatOptions } from './composer/pickers/NativeChatMentionChatList'

const memberOf = (room: NativeChatComposerRoom | undefined, value: string) =>
  room?.mentions.find((mention) => nativeChatMentionValue(mention) === value)

const NO_MATCHES: NativeChatMentionFiles = { files: [], loading: false, failed: false }
const NO_NOTICES: readonly NativeChatComposerNotice[] = []

/** While a pickable member's name matches, an `@` query may hold spaces (`@eng n`). */
export function useNativeChatMentionNameMatches(
  ownRoom: NativeChatComposerRoom | undefined
): ((query: string) => boolean) | undefined {
  const botChatRoom = useContext(NativeChatBotChatRoomContext)
  const mentions = (ownRoom ?? botChatRoom)?.mentions
  const group = !!ownRoom?.replies
  return useMemo(
    () =>
      mentions
        ? (query: string) =>
            !(group && query.includes('\t')) && nativeChatRoomNameMatches(mentions, query)
        : undefined,
    [group, mentions]
  )
}

/** `@` names workspace files, or in a room its members (the owner's bots above the files in any other
 *  chat), in the file menu's shape so keys are shared; a bot's row opens its chats one level down. */
// oxlint-disable-next-line max-lines-per-function -- mention resolution keeps file, room and conversation picker state in one hook.
export function useNativeChatComposerMentions(
  ownRoom: NativeChatComposerRoom | undefined,
  draft: string,
  picker: {
    autocomplete: ComposerAutocomplete
    completeMention: (path: string, token?: NativeChatMentionToken, from?: number) => void
  },
  {
    input,
    environmentId,
    caret: caretAt,
    notices = NO_NOTICES,
    setActiveSuggestion,
    ...files
  }: {
    input?: RefObject<NativeChatComposerInput | null>
    environmentId?: string
    terminalTabId: string
    structuredWorktreeId: string | undefined
    caret?: number
    /** The composer's own notices; a picked chat that can't go adds its own. */
    notices?: readonly NativeChatComposerNotice[]
    setActiveSuggestion: Dispatch<SetStateAction<number>>
  }
) {
  const t = useTranslate()
  const caret = caretAt ?? draft.length
  const { completeMention } = picker
  const typedQuery =
    picker.autocomplete.mode === 'mention' ? (picker.autocomplete.query ?? null) : null
  // Other chats list the owner's bots (a bot's own chat, its other bots); a group room brings its own members.
  const botChatRoom = useContext(NativeChatBotChatRoomContext)
  const chatPicker = useContext(NativeChatBotChatPickerContext)
  const room = ownRoom ?? botChatRoom
  // A group room keeps its own `@name` recipients: its members' chats are never offered there.
  const drillPicker = ownRoom ? undefined : chatPicker
  const complete = useCallback(
    (from: number, token: string) => completeMention('', token, from),
    [completeMention]
  )
  const drill = useNativeChatMentionChatDrill({
    picker: drillPicker,
    draft,
    caret,
    mentionOpen: typedQuery !== null,
    mentionQuery: typedQuery,
    complete
  })
  // Back from a bot's chats, the bots show for the `@query` they were found by.
  const spaced =
    input && !ownRoom && picker.autocomplete.mode === 'none'
      ? matchMentionTrigger(draft.slice(0, caret), (value) => value.includes(' '))
      : null
  const matches = useConversationMentions(
    !input || ownRoom || drill.open || drill.parent ? null : (typedQuery ?? spaced?.query ?? null),
    environmentId
  )
  const titleMatch = spaced !== null && matches.rows.size > 0
  const query = drill.parent?.query ?? typedQuery ?? (titleMatch ? spaced.query : null)
  const opened = query !== null && !ownRoom ? botChatRoom?.opened : undefined
  useEffect(() => {
    opened?.()
  }, [opened])
  const recent = useNativeChatRecentMentions()
  // A query with a space names a bot; file names never hold one.
  const fileQuery = query !== null && /\s/.test(query) ? null : query
  const workspaceFiles = useNativeChatMentionFiles({
    ...files,
    query: room && !room.withFiles ? null : fileQuery
  })
  const ranked = useMemo(
    () => (room && query !== null ? rankNativeChatRoomMembers(room.mentions, query, recent) : null),
    [room, query, recent]
  )
  const pickable = useMemo(
    () => ranked?.matches.filter((match) => !match.unavailable).map((match) => match.value) ?? [],
    [ranked]
  )
  const existing = useMemo<NativeChatMentionFiles>(() => {
    if (!room) {
      return workspaceFiles
    }
    if (room.withFiles) {
      return fileQuery === null
        ? { files: pickable, loading: false, failed: false }
        : { ...workspaceFiles, files: [...pickable, ...workspaceFiles.files] }
    }
    return query === null ? NO_MATCHES : { files: pickable, loading: false, failed: false }
  }, [room, query, fileQuery, pickable, workspaceFiles])
  const mentionFiles = useMemo<NativeChatMentionFiles>(
    () => ({
      ...existing,
      files: [...existing.files, ...matches.rows.keys()],
      conversations: matches.rows,
      loading: existing.loading || (query !== null && matches.loading),
      historyFailed: matches.failed
    }),
    [existing, matches, query]
  )
  const botIdOf = useCallback((value: string) => memberOf(room, value)?.id ?? null, [room])
  const chooseMention = useCallback(
    (value: string) => {
      const session = matches.rows.get(value)
      if (input && session && query !== null) {
        const reference = aiVaultConversationReference(session)
        if (reference) {
          pickConversationMention(input, reference, query)
        }
        return
      }
      const id = botIdOf(value)
      // The chat's own bot alone is this chat's bot: its row opens its other chats instead.
      if (id !== null && drillPicker && id === drillPicker.selfId) {
        drill.enter(id)
        return
      }
      const token = ownRoom ? undefined : botChatRoom?.token?.(value)
      const member = memberOf(room, value)
      if (member) {
        // Keyed the way the ranking reads it, so a member with a key but no recentKey still leads.
        recordNativeChatRecentMention(member.recentKey ?? member.name)
      }
      // Back from a bot's chats, the pick replaces the `@` and the filter typed after it.
      const picked = member
        ? (token ?? (ownRoom?.replies ? botGroupMentionToken(member.name) : `@${member.name}`))
        : undefined
      if (drill.parent) {
        completeMention(value, picked, drill.parent.from)
      } else {
        completeMention(value, picked)
      }
    },
    [
      botIdOf,
      drillPicker,
      drill,
      completeMention,
      room,
      ownRoom,
      botChatRoom,
      matches,
      input,
      query
    ]
  )

  const chosen = useBotChatPillChecks(draft, chatPicker)
  // Keep the toolbar stable while the audience label stays the same.
  const replies = room?.replies
  const label = useMemo(() => replies?.label(draft), [replies, draft])
  const replyControl = useMemo(
    () =>
      replies && label !== undefined
        ? (focusComposer?: () => void) => replies.render(label, focusComposer)
        : null,
    [replies, label]
  )
  const chats = useMemo(
    () => (drillPicker ? { picker: drillPicker, drill } : undefined),
    [drillPicker, drill]
  )
  const roomContext = useMemo<ContextType<typeof NativeChatRoomContext>>(
    () =>
      room
        ? {
            replies: replyControl,
            mentions: room.mentions,
            withFiles: room.withFiles === true,
            holdsContextUsage: room.holdsContextUsage,
            unavailable:
              ranked?.matches.filter((match) => match.unavailable).map((match) => match.value) ??
              [],
            matches: ranked?.matches,
            recentCount: ranked?.recentCount ?? 0,
            query: query ?? '',
            ...(chats ? { chats } : {})
          }
        : null,
    [room, replyControl, ranked, query, chats]
  )

  const handleKey = useCallback(
    (event: KeyboardEvent<HTMLElement>, activeSuggestion: number): boolean => {
      // Alt+↓ opens the chat list of the bot pill beside the caret.
      if (event.key === 'ArrowDown' && event.altKey && !event.metaKey && !event.ctrlKey) {
        const index = chosen.pills.findIndex(
          (entry) => entry.start <= caret && caret <= entry.end + 1
        )
        const pill = chosen.pills[index]
        if (pill && chatPicker && (pill.chatId || chatPicker.offers(pill.id))) {
          event.preventDefault()
          chosen.chooser.open(index)
          return true
        }
        return false
      }
      const files = mentionFiles.files
      const highlighted =
        query !== null && files.length > 0
          ? botIdOf(files[Math.min(activeSuggestion, files.length - 1)] ?? '')
          : null
      return drill.onKey(event, highlighted)
    },
    [botIdOf, caret, chatPicker, chosen, drill, mentionFiles.files, query]
  )

  const notice = useMemo((): NativeChatComposerNotice | null => {
    const held = chosen.held
    if (!held || held.pick.state !== 'unavailable') {
      return null
    }
    const { retry } = held.pick
    return {
      key: 'bot-chat-unavailable',
      kind: 'error',
      text: typeof held.pick.why === 'string' ? held.pick.why : '',
      content: held.pick.why,
      action: retry
        ? { label: t('components.native-chat.composer.retryChats', 'Retry'), onClick: retry }
        : {
            label: t('components.native-chat.composer.chooseChat', 'Choose chat'),
            onClick: () => chosen.chooser.open(held.index)
          }
    }
  }, [chosen, t])

  const drilled = drill.open !== null
  const parentFrom = drill.parent?.from ?? null
  // A bot's chats, and the bots after going back from them, keep the `@` list open while the text
  // after the `@` has spaces its trigger can't hold.
  const autocomplete = useMemo<ComposerAutocomplete>(
    () =>
      (titleMatch || drilled || parentFrom !== null) && picker.autocomplete.mode !== 'mention'
        ? { mode: 'mention', query: query ?? '', triggerKey: `@:${parentFrom ?? 'chats'}` }
        : picker.autocomplete,
    [titleMatch, drilled, parentFrom, picker.autocomplete, query]
  )
  // Not `listed`: a bot's chats keep their own highlight, and going back returns to the bot's row.
  const navigateSuggestion = useNativeChatPreferredSuggestion(
    autocomplete,
    mentionFiles.files,
    draft,
    caret,
    setActiveSuggestion
  )
  // While a bot's chats show, the focused editor names their highlighted option, not a bot's.
  const shown = drillPicker?.shown
  const chatOptions = useMemo(
    () =>
      drill.open && shown?.botId === drill.open.botId
        ? nativeChatMentionChatOptions(shown, drill.open.filter)
        : null,
    [drill.open, shown]
  )
  const listed = useMemo<NativeChatMentionFiles>(
    () =>
      drilled
        ? { files: chatOptions?.map((chat) => chat.id) ?? [], loading: false, failed: false }
        : mentionFiles,
    [drilled, chatOptions, mentionFiles]
  )
  const allNotices = useMemo(() => (notice ? [...notices, notice] : notices), [notices, notice])

  const sendHeldReason = useMemo(() => {
    const held = chosen.held
    if (!held) {
      return undefined
    }
    if (held.pick.state === 'unavailable') {
      return typeof held.pick.why === 'string' && held.pick.why.trim() !== ''
        ? held.pick.why
        : t('components.native-chat.composer.mentionUnavailable', "Can't send to this chat")
    }
    return t('components.native-chat.composer.mentionChecking', "Checking the bot's chat…")
  }, [chosen.held, t])

  return {
    autocomplete,
    notices: allNotices,
    /** The `@` list's options: a bot's chats while they show (by id), else bots and files. */
    listed,
    /** The highlighted option among `listed` while a bot's chats show; else the composer's own. */
    activeIndex: drilled ? drill.activeIndex : null,
    /** Arrow-key and hover highlight moves; rows that change keep the row they land on until the next edit. */
    navigateSuggestion,
    mentionFiles,
    chooseMention,
    roomContext,
    hint: room?.placeholder,
    handleKey,
    /** A picked chat Send can't carry yet: still being checked, or unavailable. */
    sendHeld: chosen.held !== null,
    /** Hover reason when a picked bot chat holds Send. */
    sendHeldReason,
    sendHold: { mentionHold: chosen.held !== null, mentionHoldReason: sendHeldReason },
    submitHold: { held: chosen.held !== null, heldReason: sendHeldReason },
    chooser: chosen.chooser
  }
}
