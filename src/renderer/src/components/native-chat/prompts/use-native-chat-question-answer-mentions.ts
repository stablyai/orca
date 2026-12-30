// Bot `@` mention menu, chat drill-down, and keyboard handling for a question card's answer field.
import {
  useCallback,
  useContext,
  useEffect,
  useId,
  useMemo,
  useState,
  type ContextType,
  type KeyboardEvent,
  type RefObject
} from 'react'
import {
  editReplacesTriggerToken,
  matchMentionTrigger
} from '#shared/native-chat/input/composer/native-chat-composer-autocomplete'
import {
  nativeChatRoomNameMatches,
  rankNativeChatRoomMembers
} from '#shared/native-chat/input/native-chat-room-mentions'
import { nativeChatMentionValue } from '../composer/native-chat-composer-types'
import type { NativeChatMentionFiles } from '../composer/pickers/use-native-chat-mention-files'
import { useNativeChatMentionChatDrill } from '../composer/pickers/use-native-chat-mention-chat-drill'
import { nativeChatMentionChatOptions } from '../composer/pickers/NativeChatMentionChatList'
import {
  recordNativeChatRecentMention,
  useNativeChatRecentMentions
} from '../native-chat-recent-mentions'
import {
  NativeChatBotChatPickerContext,
  NativeChatBotChatRoomContext,
  type NativeChatRoomContext
} from '../native-chat-room-context'
import {
  useQuestionAnswerChatMentionNotice,
  useQuestionAnswerMentionField
} from './use-native-chat-question-answer-mention-field'

const NO_FILES: NativeChatMentionFiles = { files: [], loading: false, failed: false }

export function useNativeChatQuestionAnswerMentions({
  step,
  value,
  disabled,
  typedValue,
  oneLine,
  inputRef,
  onChange,
  onChoose
}: {
  step: number
  value: string
  disabled: boolean
  typedValue: boolean
  oneLine: boolean
  inputRef: RefObject<HTMLTextAreaElement | null>
  onChange: (value: string) => void
  onChoose: () => void
}) {
  const room = useContext(NativeChatBotChatRoomContext)
  const chatPicker = useContext(NativeChatBotChatPickerContext)
  const listboxId = `native-chat-question-mention-${useId().replaceAll(':', '')}`

  const [lastStep, setLastStep] = useState(step)
  const [dismissed, setDismissed] = useState<string | null>(null)
  const [activeRow, setActiveRow] = useState<{ query: string; index: number }>({
    query: '',
    index: 0
  })

  const stepChanged = step !== lastStep
  if (stepChanged) {
    setLastStep(step)
    setDismissed(null)
    setActiveRow({ query: '', index: 0 })
  }

  const hasBots = !typedValue && Boolean(room && room.mentions.length > 0)
  const mentionNameMatches = useMemo(
    () =>
      hasBots && room
        ? (query: string) => nativeChatRoomNameMatches(room.mentions, query)
        : undefined,
    [hasBots, room]
  )

  const reconcileDismissal = useCallback(
    (previous: string, next: string, nextCaret: number) => {
      if (!dismissed) {
        return
      }
      if (editReplacesTriggerToken(previous, next, dismissed)) {
        setDismissed(null)
        return
      }
      const nextMatch = matchMentionTrigger(next.slice(0, nextCaret), mentionNameMatches)
      if (!nextMatch || `@:${nextMatch.start}` !== dismissed) {
        setDismissed(null)
      }
    },
    [dismissed, mentionNameMatches]
  )
  const resetMenu = useCallback(() => {
    setActiveRow({ query: '', index: 0 })
    setDismissed(null)
  }, [])

  const { display, caret, focused, completeMention, applyEdit, syncSelection, onFocus, onBlur } =
    useQuestionAnswerMentionField({
      stepChanged,
      value,
      typedValue,
      oneLine,
      inputRef,
      mentionNameMatches,
      onChange,
      onChoose,
      onAfterEdit: reconcileDismissal,
      onAfterInsert: resetMenu
    })

  const active = hasBots && !disabled && focused
  const match = useMemo(
    () => (active ? matchMentionTrigger(value.slice(0, caret), mentionNameMatches) : null),
    [active, caret, mentionNameMatches, value]
  )
  const triggerKey = match ? `@:${match.start}` : null
  const typedQuery = match && triggerKey !== dismissed ? match.query : null

  const completeChat = useCallback(
    (from: number, token: string) => completeMention(token, '', from),
    [completeMention]
  )
  const drill = useNativeChatMentionChatDrill({
    picker: active && room?.token ? chatPicker : undefined,
    draft: value,
    // A negative caret on step transition closes any chat drill-down from the previous step.
    caret: stepChanged || !active ? -1 : caret,
    mentionOpen: typedQuery !== null,
    mentionQuery: typedQuery,
    complete: completeChat
  })

  const query = active ? (drill.parent?.query ?? typedQuery) : null
  const opened = query !== null ? room?.opened : undefined
  useEffect(() => {
    opened?.()
  }, [opened])

  const recent = useNativeChatRecentMentions()
  const ranked = useMemo(
    () => (room && query !== null ? rankNativeChatRoomMembers(room.mentions, query, recent) : null),
    [room, query, recent]
  )
  const pickable = useMemo(
    () => ranked?.matches.filter((entry) => !entry.unavailable).map((entry) => entry.value) ?? [],
    [ranked]
  )
  const mentionFiles = useMemo<NativeChatMentionFiles>(
    () => (query === null ? NO_FILES : { files: pickable, loading: false, failed: false }),
    [pickable, query]
  )

  const memberOf = useCallback(
    (entryValue: string) =>
      room?.mentions.find((mention) => nativeChatMentionValue(mention) === entryValue),
    [room]
  )
  const chooseMention = useCallback(
    (entryValue: string) => {
      if (!room) {
        return
      }
      const member = memberOf(entryValue)
      if (!member) {
        return
      }
      if (member.id !== undefined && room.token && chatPicker && member.id === chatPicker.selfId) {
        drill.enter(member.id)
        return
      }
      const token = room.token?.(entryValue) ?? `@${member.name}`
      recordNativeChatRecentMention(member.recentKey ?? member.name)
      completeMention(token, member.name, drill.parent?.from)
    },
    [chatPicker, completeMention, drill, memberOf, room]
  )

  const drilled = active && drill.open !== null
  const shown = chatPicker?.shown
  const chatOptions = useMemo(
    () =>
      drilled && drill.open && shown?.botId === drill.open.botId
        ? nativeChatMentionChatOptions(shown, drill.open.filter)
        : null,
    [drill.open, drilled, shown]
  )
  const listed = useMemo<NativeChatMentionFiles>(
    () =>
      drilled
        ? { files: chatOptions?.map((chat) => chat.id) ?? [], loading: false, failed: false }
        : mentionFiles,
    [chatOptions, drilled, mentionFiles]
  )

  const queryKey = query ?? ''
  const activeSuggestion = activeRow.query === queryKey ? activeRow.index : 0
  const activeIndex = drilled ? drill.activeIndex : activeSuggestion
  const hoverMention = useCallback(
    (index: number) => setActiveRow({ query: queryKey, index }),
    [queryKey]
  )

  const chats = useMemo(
    () => (room?.token && chatPicker ? { picker: chatPicker, drill } : undefined),
    [chatPicker, drill, room]
  )
  const roomContext = useMemo<ContextType<typeof NativeChatRoomContext>>(
    () =>
      room && query !== null
        ? {
            replies: null,
            mentions: room.mentions,
            // Preserve the Bots heading and paused bots without running workspace file search.
            withFiles: room.withFiles === true,
            unavailable:
              ranked?.matches.filter((entry) => entry.unavailable).map((entry) => entry.value) ??
              [],
            matches: ranked?.matches,
            recentCount: ranked?.recentCount ?? 0,
            query,
            ...(chats ? { chats } : {})
          }
        : null,
    [chats, query, ranked, room]
  )

  const notice = useQuestionAnswerChatMentionNotice(value, typedValue, chatPicker)
  const open = active && (drilled || query !== null)
  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
      if (!open) {
        return false
      }
      const items = mentionFiles.files
      const highlightedBotId =
        query !== null && items.length > 0
          ? (memberOf(items[Math.min(activeSuggestion, items.length - 1)] ?? '')?.id ?? null)
          : null
      if (drill.onKey(event, highlightedBotId)) {
        if (event.key === 'Escape') {
          event.stopPropagation()
        }
        return true
      }
      if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && items.length > 0) {
        event.preventDefault()
        const delta = event.key === 'ArrowDown' ? 1 : -1
        setActiveRow({
          query: queryKey,
          index: (activeSuggestion + delta + items.length) % items.length
        })
        return true
      }
      if ((event.key === 'Enter' || event.key === 'Tab') && !event.shiftKey && items.length > 0) {
        event.preventDefault()
        chooseMention(items[Math.min(activeSuggestion, items.length - 1)]!)
        return true
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setDismissed(triggerKey ?? `@:${drill.parent?.from ?? 0}`)
        return true
      }
      return false
    },
    [
      activeSuggestion,
      chooseMention,
      drill,
      memberOf,
      mentionFiles.files,
      open,
      query,
      queryKey,
      triggerKey
    ]
  )

  return {
    display,
    open,
    listboxId,
    listed,
    activeIndex,
    roomContext,
    notice,
    chooseMention,
    hoverMention,
    applyEdit,
    syncSelection,
    onFocus,
    onBlur,
    onKeyDown
  }
}
