import { NativeChatPromptEditor } from './NativeChatPromptEditor'
import { NativeChatComposerFormatToolbar } from './markdown/NativeChatComposerFormatToolbar'
import { removeComposerAttachment } from './native-chat-attachment-removal'
import { notifyNativeChatComposerState } from '@/store/native-chat/mounted-composers/native-chat-composer-mount'
import type { NativeChatComposerInput } from './native-chat-composer-input'
import { useCallback, useId, useLayoutEffect, useMemo, useRef } from 'react'
import { flushSync } from 'react-dom'
import { cn } from '@/lib/class-names'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useAppStore } from '@/store/index'
import { keybindingMatchesAction } from '#shared/keybindings/matching'
import type { StepEffort } from '#shared/native-chat/input/session-options/native-chat-effort-levels'
import { NativeChatComposerMenus } from '../pickers/NativeChatComposerMenus'
import { NativeChatComposerActions } from '../controls/NativeChatComposerActions'
import { NativeChatComposerNotices } from '../controls/NativeChatComposerNotices'
import { NativeChatReplyStrip } from '../reply/NativeChatReplyStrip'
import { NativeChatImageAttachmentPreview } from '../../attachments/chips/NativeChatImageAttachmentPreview'
import {
  type NativeChatFileDropHint,
  NativeChatImageDropSlot,
  useNativeChatFileDropHint
} from '../../attachments/intake/NativeChatFileDropHint'

import { useNativeChatComposerDraftUnsaved } from '../../drafts/use-native-chat-draft-unsaved'
import { useNativeChatComposerGlow } from '../../native-chat-composer-glow'
import { nativeChatComposerPlaceholder } from '../controls/native-chat-composer-placeholder'
import { useTranslate } from '@/i18n/use-translate'
import { useLatestHandler } from '@/lib/use-latest-handler'
import type { NativeChatComposerFieldProps } from '../../native-chat-composer-field-props'
import { imeComposedSegment } from '@/lib/text-input/ime/ime-composed-segment'
import { useMacHangulSendChord } from '@/lib/text-input/ime/mac-hangul-send-chord'
import {
  acceptNativeChatPromptSuggestion,
  insertNativeChatPromptSuggestion
} from './native-chat-prompt-suggestion-accept'
import { NativeChatPromptSuggestionBadge } from './NativeChatPromptSuggestionBadge'
import { noteComposerKey } from '@/lib/text-input/focus/native-chat-prompt-card-draft-handoff'
import { useNativeChatDockJoinedCard } from '../../pane/dock/native-chat-dock-joined-card'

function noop(): void {}

export function pressedEffortStep(event: KeyboardEvent): 1 | -1 | null {
  const platform = getShortcutPlatform()
  const { keybindings } = useAppStore.getState()
  if (keybindingMatchesAction('chat.increaseEffort', event, platform, keybindings)) {
    return 1
  }
  return keybindingMatchesAction('chat.decreaseEffort', event, platform, keybindings) ? -1 : null
}

function ComposerAttachmentRow({
  children,
  hasImages,
  hint
}: {
  children: React.ReactNode
  hasImages: boolean
  hint: NativeChatFileDropHint | null
}): React.JSX.Element {
  const slot = hint?.kind === 'image' || hint?.kind === 'preparing' ? hint : null
  const visible = hasImages || slot !== null
  return (
    <div
      data-native-chat-composer-attachments={visible ? '' : undefined}
      className={cn(
        'relative flex w-full flex-wrap content-start gap-2 px-1',
        visible && 'mb-2 pt-1.5',
        !hasImages && [
          'overflow-hidden motion-safe:transition-[height,margin,padding] motion-safe:duration-150 motion-safe:ease-out',
          slot ? 'h-15.5' : 'h-0'
        ]
      )}
    >
      {children}
      {slot && <NativeChatImageDropSlot hint={slot} compact={hasImages} />}
    </div>
  )
}

export function NativeChatComposerField({
  editSession,
  draftScopeKey,
  positionTarget,
  textareaRef,
  draft,
  disabled,
  hasPty,
  canSend,
  placeholderHint,
  idleHint,
  promptSuggestion,
  autocomplete,
  mentionFiles,
  activeSuggestion,
  notices,
  imageAttachments,
  numberImages = false,
  acceptsImages = true,
  attachmentEnvironmentId,
  terminalHost,
  sendButtonDisabled,
  sendBlockedReason,
  sendPending = false,
  isWorking,
  hasDraft = false,
  alternateSend,
  isStopping = false,
  afterStop,
  attachDisabled,
  dictationDisabled,
  isDictating,
  isDictationHoldMode,
  imeEnterGesture,
  onDraftChange,
  onTextareaSelect,
  onKeyDown,
  onImeSettled,
  onPaste,
  pickerListboxId,
  onChoosePickerItem,
  onRetrySkills,
  onChooseMentionFile,
  onHoverMentionOption,
  onRemoveImageAttachment,
  onAttach,
  onDictationToggle,
  onDictationHoldStart,
  onDictationHoldEnd,
  onSend,
  steerPreview = null,
  steerInterrupts,
  onSteerPreview,
  onStop,
  sessionOptionsSurface,
  sessionOptionsSnapshot,
  contextUsage,
  sessionOptionsPickerRequest,
  harnessSwitch,
  goalMode,
  agent,
  launchPrompt,
  workspaceFooter,
  sideChat
}: NativeChatComposerFieldProps): React.JSX.Element {
  const t = useTranslate()
  // Save is disabled and so never focused: the box names why too, so Enter doing nothing is explained.
  const saveReasonId = useId()
  const saveReason = editSession && sendButtonDisabled ? editSession.saveBlockedReason : undefined
  const draftNotSaved = useNativeChatComposerDraftUnsaved(draftScopeKey)
  const glowing = useNativeChatComposerGlow(draftScopeKey)
  const dropHint = useNativeChatFileDropHint(draftScopeKey)
  const optionCount =
    autocomplete.mode === 'slash'
      ? autocomplete.items.length
      : autocomplete.mode === 'mention'
        ? mentionFiles.files.length
        : 0
  // Value the IME started from, and whether a programmatic clear was dropped on top of it.
  const compositionBaseRef = useRef('')
  const imageRow = useMemo(() => imageAttachments.map(({ id }) => id), [imageAttachments])
  const reorderHint =
    imageRow.length > 1
      ? t(
          'components.native-chat.composer.imageReorderHint',
          'Drag to reorder, or press Shift with the Left or Right arrow key.'
        )
      : undefined
  const droppedDraftClearRef = useRef(false)
  // Remember the editor’s last draft because chip node views can flushSync a render before its onChange publishes.
  const editorDraftRef = useRef<string | null>(null)

  const settleImeValue = (element: NativeChatComposerInput): void => {
    if (droppedDraftClearRef.current) {
      droppedDraftClearRef.current = false
      const composed = imeComposedSegment(compositionBaseRef.current, element.value)
      // Empty first: that is the dropped clear, so Undo forgets the sent text here too.
      element.value = ''
      element.value = composed
      editorDraftRef.current = element.value
    }
    onImeSettled(element)
  }

  // Why: stable identities let the memoized editor and actions skip the per-keystroke render (#35836).
  const editorChange = useLatestHandler((input: NativeChatComposerInput) => {
    const value = input.value
    editorDraftRef.current = value
    onDraftChange(value, input)
  })
  const editorSelect = useLatestHandler(onTextareaSelect)
  // An open picker takes Tab first; another mode's hint outranks the suggestion.
  const suggestion = autocomplete.mode === 'none' ? promptSuggestion : undefined
  const placeholderSuggestion =
    !launchPrompt && !editSession && !goalMode?.active && placeholderHint == null && !disabled
      ? suggestion
      : undefined
  // A disabled box already dims to half, so its hint keeps the faint tone.
  const showsIdleHint =
    idleHint != null &&
    !disabled &&
    !launchPrompt &&
    !editSession &&
    !goalMode?.active &&
    placeholderHint == null &&
    suggestion == null
  const stepEffort = useRef<StepEffort | null>(null)
  const hangulChord = useMacHangulSendChord()
  const editorKeyDownCapture = useLatestHandler((event: React.KeyboardEvent<HTMLDivElement>) => {
    noteComposerKey(event)
    if (hangulChord.ownsKeyDown(event.nativeEvent)) {
      event.preventDefault()
      return
    }
    const effortStep = pressedEffortStep(event.nativeEvent)
    if (
      effortStep !== null &&
      !event.defaultPrevented &&
      !disabled &&
      !event.nativeEvent.isComposing &&
      event.keyCode !== 229 &&
      !imeEnterGesture.isComposing() &&
      autocomplete.mode === 'none' &&
      (launchPrompt?.toolbar?.stepEffortRef ?? stepEffort).current?.(effortStep)
    ) {
      event.preventDefault()
      event.stopPropagation()
      return
    }
    if (
      !imeEnterGesture.ownsKeyDown(event) &&
      !acceptNativeChatPromptSuggestion(
        event,
        placeholderSuggestion,
        textareaRef.current,
        imeEnterGesture.isComposing
      )
    ) {
      onKeyDown(event)
    }
  })
  const acceptSuggestion = useLatestHandler(() => {
    insertNativeChatPromptSuggestion(
      placeholderSuggestion,
      textareaRef.current,
      imeEnterGesture.isComposing
    )
  })
  const editorBlur = useLatestHandler(() => {
    const compositionWasActive = imeEnterGesture.isComposing()
    imeEnterGesture.reset()
    if (compositionWasActive) {
      settleImeValue(textareaRef.current!)
    }
    notifyNativeChatComposerState()
  })
  const editorCompositionStart = useLatestHandler(() => {
    if (imeEnterGesture.isComposing()) {
      imeEnterGesture.setComposing(false)
      // Settle the interrupted composition before the new one takes browser ownership.
      flushSync(() => settleImeValue(textareaRef.current!))
    }
    compositionBaseRef.current = textareaRef.current!.value
    imeEnterGesture.setComposing(true)
  })
  const editorCompositionEnd = useLatestHandler((event: React.CompositionEvent<HTMLDivElement>) => {
    const compositionWasActive = imeEnterGesture.isComposing()
    imeEnterGesture.setComposing(false)
    if (compositionWasActive) {
      settleImeValue(textareaRef.current!)
    }
    notifyNativeChatComposerState()
    // A launch card takes the chord before this field, so a press delivered again would launch twice.
    if (launchPrompt === undefined) {
      hangulChord.replayAfterCommit(event.nativeEvent, () => {
        if (textareaRef.current) {
          flushSync(() => settleImeValue(textareaRef.current!))
        }
      })
    }
  })
  const editorPaste = useLatestHandler(onPaste)
  const attach = useLatestHandler(onAttach)
  const dictationToggle = useLatestHandler(onDictationToggle)
  const dictationHoldStart = useLatestHandler(onDictationHoldStart)
  const dictationHoldEnd = useLatestHandler(onDictationHoldEnd)
  const send = useLatestHandler(onSend)
  const runSteerPreview = useLatestHandler(onSteerPreview ?? noop)
  const stop = useLatestHandler(onStop ?? noop)
  const exitGoalMode = useLatestHandler(goalMode?.exit ?? noop)

  // Browser owns the provisional value; React synchronizes drafts only between IME sessions.
  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) {
      return
    }
    if (imeEnterGesture.isComposing()) {
      // Remember async send clears during composition so sent text cannot leak into the next message; other drafts still yield to IME.
      droppedDraftClearRef.current =
        droppedDraftClearRef.current || (draft === '' && textarea.value !== '')
      return
    }
    droppedDraftClearRef.current = false
    if (draft !== editorDraftRef.current && textarea.value !== draft) {
      textarea.value = draft
    }
    editorDraftRef.current = draft
  }, [draft, imeEnterGesture, textareaRef])

  // Stable so the memoized option pickers keep their identity.
  const focusComposer = useCallback(() => textareaRef.current?.focus(), [textareaRef])
  // A launch prompt is the top of its launch card, so it draws no card of its own.
  const launch = launchPrompt !== undefined
  // Beside the text only when dictation is all there is.
  const oneRow = launch && !launchPrompt.toolbar
  // A queued-message edit sits inside its queue row, so it skips the dock's strip, gutter and column.
  const docked = !launch && !editSession
  const card = useRef<HTMLDivElement>(null)
  const removeAttachment = useLatestHandler((id: string) => {
    removeComposerAttachment(card.current, () => onRemoveImageAttachment(id))
    // The remove button left with its tile, so Enter must send again.
    focusComposer()
  })
  const joined = useNativeChatDockJoinedCard('composer')
  const joinedCard = docked ? joined : null

  return (
    <div
      data-composer-field={launch ? undefined : ''}
      className={cn(!launch && '@container/composer-field shrink-0', docked && 'bg-chat-pane')}
    >
      <div className={docked ? 'native-chat-composer-gutter pt-2 pb-4' : undefined}>
        <div
          className={cn('relative w-full', docked && 'mx-auto max-w-(--chat-content-max-width)')}
        >
          <NativeChatComposerMenus
            autocomplete={autocomplete}
            mention={mentionFiles}
            activeIndex={activeSuggestion}
            listboxId={pickerListboxId}
            onChooseItem={onChoosePickerItem}
            onRetrySkills={onRetrySkills}
            onChooseMention={onChooseMentionFile}
            onHoverMention={onHoverMentionOption}
          />
          <NativeChatComposerNotices
            notices={notices.map((notice) =>
              // A dismissed row takes its focused × with it; the message box gets focus back.
              notice.onDismiss
                ? {
                    ...notice,
                    onDismiss: () => {
                      notice.onDismiss?.()
                      textareaRef.current?.focus()
                    }
                  }
                : notice
            )}
            className="mb-1.5"
          />
          {joinedCard}
          <div
            ref={card}
            data-native-chat-dock-pinned={launch ? undefined : ''}
            className={cn(
              // Use a constant container border so focus changes cannot flash it.
              'group/composer p-1.5',
              !launch && 'border shadow-xs',
              // Inside the queue card, no rounder than the card around it.
              editSession ? 'rounded-lg' : 'rounded-xl',
              // A joined card above makes the two one shape.
              joinedCard !== null && 'rounded-t-none',
              !launch && 'native-chat-composer-card',
              !launch && 'border-chat-composer-border bg-chat-composer-surface',
              // Contain caret-blink repaint to the composer; keep 4px slack around overhanging attachment buttons, while menus use portals.
              '[contain:paint]',
              'outline-2 -outline-offset-2 motion-safe:transition-[outline-color] motion-safe:duration-150',
              dropHint && dropHint.kind !== 'preparing'
                ? 'outline-theme-accent forced-colors:outline-[Highlight]'
                : 'outline-transparent forced-colors:outline-none',
              glowing && 'native-chat-composer-glow'
            )}
          >
            {placeholderHint && draft && placeholderHint !== sendBlockedReason ? (
              <p className="px-1.5 pt-1 text-xs text-chat-foreground-faint">{placeholderHint}</p>
            ) : null}
            <NativeChatReplyStrip scopeKey={draftScopeKey} agent={agent} onDone={focusComposer} />
            <ComposerAttachmentRow
              hasImages={imageAttachments.length > 0}
              hint={docked && acceptsImages ? dropHint : null}
            >
              {imageAttachments.map((attachment, index) => (
                <NativeChatImageAttachmentPreview
                  key={attachment.id}
                  attachment={attachment}
                  hostEnvironmentId={attachmentEnvironmentId}
                  terminalHost={terminalHost}
                  notesScopeKey={draftScopeKey}
                  number={numberImages ? index + 1 : undefined}
                  canReorder={!disabled && (acceptsImages || !attachment.pending)}
                  reorderHint={reorderHint}
                  onRemove={removeAttachment}
                />
              ))}
            </ComposerAttachmentRow>
            {launch ? null : (
              <NativeChatComposerFormatToolbar inputRef={textareaRef} disabled={disabled} />
            )}
            <div className={oneRow ? 'flex items-start' : undefined}>
              <div className={cn('group/suggestion relative', oneRow && 'min-w-0 flex-1')}>
                <NativeChatPromptEditor
                  scopeKey={draftScopeKey}
                  positionTarget={positionTarget}
                  imageRow={imageRow}
                  inputRef={textareaRef}
                  isComposing={imeEnterGesture.isComposing}
                  initialValue={draft}
                  disabled={disabled}
                  sideChat={sideChat}
                  markdownShortcuts={!launch}
                  linkedSource={launchPrompt?.toolbar?.linkedSource}
                  onUnlinkSource={launchPrompt?.toolbar?.onUnlinkSource}
                  onChange={editorChange}
                  onKeyDownCapture={editorKeyDownCapture}
                  onBlur={editorBlur}
                  onCompositionStart={editorCompositionStart}
                  onCompositionEnd={editorCompositionEnd}
                  onPasteCapture={editorPaste}
                  onSelect={editorSelect}
                  aria-expanded={autocomplete.mode !== 'none'}
                  aria-controls={autocomplete.mode !== 'none' ? pickerListboxId : undefined}
                  aria-describedby={saveReason ? saveReasonId : undefined}
                  aria-activedescendant={
                    optionCount > 0
                      ? `${pickerListboxId}-option-${Math.min(activeSuggestion, optionCount - 1)}`
                      : undefined
                  }
                  placeholder={
                    launchPrompt
                      ? launchPrompt.placeholder
                      : editSession
                        ? t('components.native-chat.queuedMessages.editMessage', 'Edit message')
                        : goalMode?.active
                          ? t(
                              'components.native-chat.goal.placeholder',
                              'Describe your goal, define measurable outcomes for best results'
                            )
                          : (placeholderHint ??
                            suggestion ??
                            idleHint ??
                            nativeChatComposerPlaceholder(hasPty, canSend, afterStop, t))
                  }
                  // Let layout handle wrapping and touch targets without JS measurement: docked chat caps the composer at 50% of the pane (8–20 lines, subtracting calc(var(--spacing)*25) for ~98px chrome, and yielding under 60cqh minus chrome/attachment height on short panes so NativeChatDock stays at level 0); launch prompt caps at 10 lines; queued edit at 8 lines.
                  // An empty launch prompt also grows to fit a wrapping placeholder: a paragraph-wide float that keeps its height, with a zero-width margin box so the caret line stays put.
                  className={cn(
                    'w-full bg-transparent px-2 py-1 text-sm outline-none',
                    launch
                      ? `${oneRow ? 'min-h-12' : 'min-h-16'} max-h-[calc(10lh+0.5rem)] text-foreground placeholder:text-muted-foreground [&_p.is-editor-empty:only-child]:before:!h-auto [&_p.is-editor-empty:only-child]:before:w-full [&_p.is-editor-empty:only-child]:before:mr-[-100%]`
                      : [
                          editSession
                            ? 'max-h-[calc(8lh+0.5rem)]'
                            : imageAttachments.length > 0
                              ? 'max-h-[min(clamp(calc(8lh+0.5rem),calc(50cqh-var(--spacing)*25),calc(20lh+0.5rem)),max(3rem,calc(60cqh-var(--spacing)*42.5)))]'
                              : 'max-h-[min(clamp(calc(8lh+0.5rem),calc(50cqh-var(--spacing)*25),calc(20lh+0.5rem)),max(3rem,calc(60cqh-var(--spacing)*25)))]',
                          'text-chat-foreground-strong placeholder:text-chat-foreground-faint [[data-native-chat-dock-fit~=composer]_[data-native-chat-dock]:has([data-native-chat-question-card])_&]:max-h-[calc(3lh+0.5rem)]'
                        ],
                    // Under its own row of images, the message box gives up lines before the
                    // transcript does, keeping 72 px: its height is its text up to that cap, so a
                    // short message stays short. A queued edit keeps its own height.
                    !launch &&
                      !editSession &&
                      imageAttachments.length > 0 &&
                      '[[data-native-chat-dock-fit~=composer]_[data-native-chat-dock]:not(:has([data-native-chat-question-card]))_&]:max-h-[max(4.5rem,calc(3lh+0.5rem))]',
                    // A room's own hint is a reminder, not a status, so it reads paler than faint text.
                    showsIdleHint && '[&_p.is-editor-empty:only-child]:before:!text-chat-hint',
                    !launch &&
                      (editSession
                        ? 'min-h-7 pointer-coarse:min-h-11'
                        : imageAttachments.length > 0
                          ? 'min-h-12 pointer-coarse:min-h-14'
                          : // Unified sidebar only: taller at rest, yet a short pane still takes it back down to 3rem.
                            'min-h-12 pointer-coarse:min-h-14 [[data-unified-sidebar]_&]:min-h-[min(4rem,max(3rem,calc(60cqh-var(--spacing)*25)))]'),
                    'overflow-y-auto scrollbar-sleek',
                    // Why: the editor is a contenteditable, which `:disabled` never matches.
                    '[&[contenteditable=false]]:cursor-not-allowed [&[contenteditable=false]]:opacity-50'
                  )}
                />
                {placeholderSuggestion ? (
                  <NativeChatPromptSuggestionBadge
                    suggestion={placeholderSuggestion}
                    onAccept={acceptSuggestion}
                  />
                ) : null}
              </div>
              <div className={oneRow ? 'shrink-0' : 'flex flex-wrap items-center gap-2 pt-0.5'}>
                <NativeChatComposerActions
                  editSession={editSession}
                  attachDisabled={attachDisabled}
                  dictationDisabled={dictationDisabled}
                  sendDisabled={sendButtonDisabled}
                  saveReasonId={saveReasonId}
                  sendBlockedReason={sendBlockedReason}
                  sendPending={sendPending}
                  draftNotSaved={draftNotSaved}
                  isWorking={isWorking}
                  hasDraft={hasDraft}
                  alternateSend={alternateSend}
                  isStopping={isStopping}
                  isDictating={isDictating}
                  isDictationHoldMode={isDictationHoldMode}
                  onAttach={attach}
                  onDictationToggle={dictationToggle}
                  onDictationHoldStart={dictationHoldStart}
                  onDictationHoldEnd={dictationHoldEnd}
                  onSend={send}
                  steerPreview={steerPreview}
                  steerInterrupts={steerInterrupts}
                  onSteerPreview={runSteerPreview}
                  onStop={onStop ? stop : undefined}
                  stepEffortRef={stepEffort}
                  sessionOptionsSurface={sessionOptionsSurface}
                  sessionOptionsSnapshot={sessionOptionsSnapshot}
                  contextUsage={contextUsage}
                  sessionOptionsPickerRequest={sessionOptionsPickerRequest}
                  harnessSwitch={harnessSwitch}
                  focusComposer={focusComposer}
                  onExitGoalMode={goalMode?.active ? exitGoalMode : undefined}
                  launchPrompt={launchPrompt?.toolbar ?? launch}
                  {...(agent ? { agent } : {})}
                />
              </div>
            </div>
          </div>
          {workspaceFooter}
        </div>
      </div>
    </div>
  )
}
