import { useContext, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useImeEnterGestureOwnership } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import type { Bot } from '#shared/bot-types'
import type { ComposerAutocomplete } from '#shared/native-chat/input/composer/native-chat-composer-autocomplete'
import { NativeChatComposerNotices } from '../../../native-chat/composer/controls/NativeChatComposerNotices'
import { NativeChatDictationButton } from '../../../native-chat/composer/controls/NativeChatDictationButton'
import type { NativeChatComposerNotice } from '../../../native-chat/composer/controls/native-chat-composer-notice'
import type { NativeChatComposerInput } from '../../../native-chat/composer/editor/native-chat-composer-input'
import { NativeChatPromptEditor } from '../../../native-chat/composer/editor/NativeChatPromptEditor'
import { useNativeChatComposerKeyDown } from '../../../native-chat/composer/editor/use-native-chat-composer-keydown'
import { useNativeChatDraftEvents } from '../../../native-chat/composer/editor/use-native-chat-draft-events'
import { NativeChatComposerMenus } from '../../../native-chat/composer/pickers/NativeChatComposerMenus'
import { NativeChatMarkdownImageOwnerContext } from '../../../native-chat/media/images/native-chat-markdown-image-owner'
import { NativeChatComposerRoomProvider } from '../../../native-chat/NativeChatComposerRoomProvider'
import { QUICK_REPLY_ROW, QUICK_REPLY_SLOT, QuickReplyKey } from './BotItemQuickReplyKey'
import { BotItemCommentRoom, useBotItemCommentPickers } from '../comments/bot-item-comment-pickers'
import { focusBotItemOther } from './bot-item-quick-reply-nav'
import type { useBotItemOtherDictation } from './use-bot-item-other-dictation'
import { BOT_ITEM_OTHER_LINE_BREAK, useBotItemOtherDraft } from './use-bot-item-other-draft'

const NO_LIST: ComposerAutocomplete = { mode: 'none' }
const NO_NOTICES: readonly NativeChatComposerNotice[] = []
const NOTHING = (): void => {}

type BotItemQuickReplyOtherFieldProps = {
  bot: Bot
  rowRef: React.RefObject<HTMLDivElement | null>
  fieldRef: React.RefObject<NativeChatComposerInput | null>
  keyLabel: string
  value: string
  onChange: (words: string) => void
  dictation: ReturnType<typeof useBotItemOtherDictation>
  /** Offers its own Send once there are words; a pick-several question is sent as a whole. */
  showSend: boolean
  sendDisabled: boolean
  onSend: () => void
  onSendToBox: () => void
}

/** The Other… row. Clicking anywhere on it types into it, as on a field; `@` mentions as in chat. */
export function BotItemQuickReplyOtherField(
  props: BotItemQuickReplyOtherFieldProps
): React.JSX.Element {
  return (
    <BotItemCommentRoom bot={props.bot}>
      <OtherField {...props} />
    </BotItemCommentRoom>
  )
}

function OtherField({
  bot,
  rowRef,
  fieldRef,
  keyLabel,
  value,
  onChange,
  dictation: { dictation, showButton },
  showSend,
  sendDisabled,
  onSend,
  onSendToBox
}: BotItemQuickReplyOtherFieldProps): React.JSX.Element {
  const t = useTranslate()
  const context = useContext(NativeChatMarkdownImageOwnerContext)?.runtimeContext
  const ime = useImeEnterGestureOwnership()
  const { scopeKey, draft, setDraft, flushDraftAppends } = useBotItemOtherDraft({
    value,
    onChange,
    inputRef: fieldRef,
    hostKey: (context && runtimeTargetEnvironmentId(context.target)) ?? 'local',
    isComposing: ime.isComposing
  })
  const [caret, setCaret] = useState(draft.length)
  const [activeSuggestion, setActiveSuggestion] = useState(0)
  const { picker, mentions } = useBotItemCommentPickers({
    bot,
    scopeKey,
    worktreeId: context?.worktreeId ?? undefined,
    draft,
    caret,
    notices: NO_NOTICES,
    setNotice: NOTHING,
    isComposing: ime.isComposing,
    input: fieldRef,
    setDraft,
    setCaret,
    setActiveSuggestion
  })
  // An answer carries no skills, so `/` stays text here.
  const list = mentions.autocomplete.mode === 'mention' ? mentions.autocomplete : NO_LIST
  const open = list.mode === 'mention'
  const events = useNativeChatDraftEvents({
    draft,
    setDraft,
    setCaret,
    setActiveSuggestion,
    handleDraftOrCaretChange: picker.handleDraftOrCaretChange,
    flushDraftAppends,
    flushPendingAttachments: NOTHING
  })
  // shortcut: a pick-several's or a set's own Send isn't held for an unavailable mentioned chat; the host refuses that chat. Lift this state when they must wait too.
  const send = (): void => {
    if (!mentions.sendHeld) {
      onSend()
    }
  }
  const listKeyDown = useNativeChatComposerKeyDown({
    autocomplete: list,
    mentionFiles: mentions.listed,
    completeMention: mentions.chooseMention,
    activeSuggestion,
    draft,
    isComposing: ime.isComposing,
    completePickerItem: NOTHING,
    dispatchPickerCommand: NOTHING,
    dismissPicker: picker.dismiss,
    interrupt: undefined,
    send,
    setActiveSuggestion: picker.navigateSuggestion,
    setDraft,
    setCaret
  })
  // Stable identities let the memoized editor skip the per-keystroke render, as in chat.
  const editorChange = useLatestHandler((input: NativeChatComposerInput) =>
    events.onDraftChange(input.value, input)
  )
  const editorSelect = useLatestHandler(events.onTextareaSelect)
  const editorKeyDown = useLatestHandler((event: React.KeyboardEvent<HTMLDivElement>) => {
    if (ime.ownsKeyDown(event) || mentions.handleKey(event, activeSuggestion)) {
      return
    }
    if (open) {
      listKeyDown(event)
    }
    if (event.key !== 'Enter' || event.defaultPrevented) {
      return
    }
    event.preventDefault()
    if (event.shiftKey || event.altKey) {
      // The words go after the box's own draft, which stays.
      onSendToBox()
    } else if (!event.repeat) {
      send()
    }
  })
  const editorPaste = useLatestHandler((event: React.ClipboardEvent<HTMLDivElement>) => {
    const text = event.clipboardData.getData('text/plain')
    const line = text.replace(BOT_ITEM_OTHER_LINE_BREAK, ' ')
    if (line !== text) {
      event.preventDefault()
      fieldRef.current?.insertText?.(line)
      fieldRef.current?.scrollCaretIntoView?.()
    }
  })
  const editorCompositionStart = useLatestHandler(() => ime.setComposing(true))
  const settleIme = (): void => {
    if (fieldRef.current) {
      events.onImeSettled(fieldRef.current)
    }
  }
  const editorCompositionEnd = useLatestHandler(() => {
    ime.setComposing(false)
    settleIme()
  })
  const editorBlur = useLatestHandler(() => {
    const composing = ime.isComposing()
    ime.reset()
    if (composing) {
      settleIme()
    }
  })
  return (
    <NativeChatComposerRoomProvider mentions={mentions}>
      <div
        ref={rowRef}
        className={cn(
          QUICK_REPLY_ROW,
          'relative cursor-text items-start py-[7.5px] focus-within:bg-foreground/5 focus-within:ring-2 focus-within:ring-ring/50 hover:bg-foreground/5'
        )}
        onPointerDown={(event) => {
          const { target } = event
          if (
            target instanceof Element &&
            // The `@` list is portaled: its presses bubble here from outside the row.
            event.currentTarget.contains(target) &&
            !fieldRef.current?.contains?.(target) &&
            !target.closest('button')
          ) {
            event.preventDefault()
            focusBotItemOther(fieldRef.current)
          }
        }}
      >
        {/* The list takes its width from here: the card's, as the row alone is too narrow for names. */}
        <div className="pointer-events-none absolute inset-y-0 -inset-x-6">
          <NativeChatComposerMenus
            autocomplete={list}
            mention={mentions.listed}
            activeIndex={mentions.activeIndex ?? activeSuggestion}
            listboxId={picker.listboxId}
            onChooseItem={NOTHING}
            onRetrySkills={NOTHING}
            onChooseMention={mentions.chooseMention}
          />
        </div>
        <span className={QUICK_REPLY_SLOT}>
          <QuickReplyKey label={keyLabel} />
        </span>
        <div className="min-w-0 flex-1">
          <NativeChatPromptEditor
            scopeKey={scopeKey}
            inputRef={fieldRef}
            isComposing={ime.isComposing}
            initialValue={draft}
            disabled={false}
            dir="auto"
            aria-label={t('bots.items.ask.otherLabel', 'Other answer')}
            aria-expanded={open}
            aria-controls={open ? picker.listboxId : undefined}
            title={t(
              'bots.items.ask.otherToBox',
              'Shift+Enter answers in the comment box, to attach files'
            )}
            placeholder={t('bots.items.ask.other', 'Other…')}
            onChange={editorChange}
            onSelect={editorSelect}
            onPasteCapture={editorPaste}
            onKeyDownCapture={editorKeyDown}
            onCompositionStart={editorCompositionStart}
            onCompositionEnd={editorCompositionEnd}
            onBlur={editorBlur}
            className="scrollbar-sleek max-h-[6lh] min-h-[1lh] overflow-y-auto bg-transparent text-foreground outline-none [&_p.is-editor-empty:only-child]:before:!text-muted-foreground"
          />
          <NativeChatComposerNotices notices={mentions.notices} className="mt-1" />
        </div>
        {showButton ? (
          <span className={QUICK_REPLY_SLOT}>
            <NativeChatDictationButton
              compact
              disabled={dictation.dictationDisabled}
              isDictating={dictation.isDictating}
              isHoldMode={dictation.isDictationHoldMode}
              onToggle={dictation.toggleDictation}
              onHoldStart={dictation.startHoldDictation}
              onHoldEnd={dictation.stopHoldDictation}
            />
          </span>
        ) : null}
        {showSend && value.trim() ? (
          <span className={QUICK_REPLY_SLOT}>
            <button
              type="button"
              disabled={sendDisabled || mentions.sendHeld}
              aria-label={t('bots.items.ask.sendOther', 'Send answer')}
              className="shrink-0 rounded outline-none focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50"
              onClick={onSend}
            >
              <QuickReplyKey label="↵" />
            </button>
          </span>
        ) : null}
      </div>
    </NativeChatComposerRoomProvider>
  )
}
