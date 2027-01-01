import {
  acceptedSuggestion,
  watchSuggestionSurface
} from '#shared/agent-session/view/live-read/prompt-suggestion-viewer'
import { MobileSlackMirrorItem } from '../slack-mirror/MobileSlackMirrorItem'
import { getNativeChatAgentProfile } from '../../../../../src/shared/native-chat/input/commands/native-chat-agent-profiles'
import {
  recordMobileNativeChatSkillPick,
  useMobileNativeChatComposerDraftUnsaved
} from './drafts/mobile-native-chat-draft-store'
import { MobileNativeChatDraftUnsavedLine } from './drafts/MobileNativeChatDraftUnsavedLine'
import { useMobileNativeChatComposerDictation } from './dictation/use-mobile-native-chat-composer-dictation'
import {
  pruneMobileNativeChatDraftSkills,
  useMobileComposerFocus
} from './drafts/mobile-native-chat-draft-inputs'
import { MobileNativeChatComposerAllocation } from './field/MobileNativeChatComposerAllocation'
import { useEffect, useRef } from 'react'
import { Keyboard, View, type HostInstance, type TextInputInstance } from 'react-native'
import Animated from 'react-native-reanimated'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { MobileNativeChatComposerSuggestions } from './menus/MobileNativeChatComposerMenu'
import { MobileNativeChatComposerPromptSuggestionSurface } from './field/MobileNativeChatComposerPromptSuggestionSurface'
import { MobileNativeChatComposerModeRow } from './field/MobileNativeChatComposerModeRow'
import { MobileNativeChatComposerAttachments } from './attachments/MobileNativeChatComposerAttachments'
import type { PendingNativeChatFile } from './attachments/mobile-native-chat-file-attachment'
import { MobileNativeChatComposerAttachButton } from './attachments/MobileNativeChatComposerAttachButton'
import { useMobileNativeChatPickerPresentation } from '../input/session-options/use-mobile-native-chat-picker-presentation'
import type { PendingNativeChatImage } from './attachments/mobile-native-chat-image-attachment'
import { mobileNativeChatComposerPasteHandler } from './attachments/mobile-native-chat-composer-paste'
import { useMobileNativeChatComposerMenu } from './menus/use-mobile-native-chat-composer-menu'
import { useMobileNativeChatMentionBots } from './menus/use-mobile-native-chat-mention-bots'
import { shownDictationPreview } from './menus/mobile-native-chat-bot-mention-display'
import { mobileNativeChatComposerStylesSheet as stylesSheet } from './field/mobile-native-chat-composer-styles'
import { composerInputStylesSheet as inputStylesSheet } from '../../../components/composer-input/composer-input-styles'
import { InputFocusBackdrop } from '../../../components/composer-input/InputFocusBackdrop'
import { MobileNativeChatComposerSendSlot } from './delivery/MobileNativeChatComposerSendSlot'
import { useMobileNativeChatComposerSend } from './delivery/use-mobile-native-chat-composer-send'
import { useMobileNativeChatHiddenCharacters } from './hidden-characters/use-mobile-native-chat-hidden-characters'
import { MobileNativeChatEditActions } from './field/MobileNativeChatEditActions'
import {
  MobileNativeChatContextLimitLine,
  mobileNativeChatContextNearLimit
} from './commands/MobileNativeChatContextUsage'
import { mobileNativeChatComposerModes } from './commands/mobile-native-chat-composer-modes'
import type { MobileNativeChatSendIntent } from './delivery/mobile-native-chat-send'
import { MobileNativeChatComposerMic } from './dictation/MobileNativeChatComposerMic'
import {
  MobileNativeChatDictationLeading,
  useMobileNativeChatDictationFailed
} from './dictation/MobileNativeChatDictationLeading'
import { useMobileNativeChatComposerCollapse } from './field/use-mobile-native-chat-composer-collapse'
import { useMobileNativeChatComposerRail } from './field/use-mobile-native-chat-composer-rail'
import { useMobileNativeChatSteerChordPreview } from './field/use-mobile-native-chat-steer-chord-preview'
import { useMobileNativeChatComposerGoalMode } from './commands/use-mobile-native-chat-composer-goal-mode'
import { useMobileNativeChatOrcaCommands } from './commands/use-mobile-native-chat-orca-commands'
import type { MobileNativeChatComposerProps as Props } from './mobile-native-chat-composer-props'
import { MobileNativeChatMcpTray } from '../mcp/MobileNativeChatMcpTray'
import { MobileNativeChatEdgeTabs } from './hidden-characters/MobileNativeChatEdgeTabs'
import { useKeyboardLeaving } from '../../../platform/keyboard/keyboard-leaving'
import { tuiAgentDisplayName } from '../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { useThemedStyles } from '../../../theme/themed-styles'

const NO_FILE_PATHS: string[] = []
const NO_ATTACHMENTS: PendingNativeChatImage[] = []
const NO_FILES: PendingNativeChatFile[] = []

/** What a chat's composer sends through, which the chat view hands down from its route. */
export type MobileNativeChatSendProps = Pick<Props, 'onSend' | 'sendFollowUp'>

export function MobileNativeChatComposer({
  roomReplies,
  inputRef,
  draftScopeKey,
  insertDictation,
  editSession,
  onPickSkill,
  value,
  onChangeText,
  onSend,
  sendSurfaceId,
  getSendCompletionGeneration,
  getComposerEditGeneration,
  agent = null,
  structured = null,
  sessionOptions,
  contextUsage = null,
  onAttachImage,
  onPasteImages,
  attachments = NO_ATTACHMENTS,
  imageSource,
  onRemoveAttachment,
  isAttaching = false,
  onMicPress,
  micActive = false,
  micStarting,
  micProcessing,
  dictationMode,
  onMicPressIn,
  onMicPressOut,
  disabled = false,
  fieldLocked = false,
  readOnly = false,
  offline = false,
  sendDisabled = false,
  placeholder,
  promptSuggestion = null,
  filePaths = NO_FILE_PATHS,
  roomMentions,
  onNeedFiles,
  fileReference,
  skillDiscovery,
  onNeedSkills,
  stop = null,
  sendFollowUp = null,
  steerHead
}: Props): React.JSX.Element {
  const inputStyles = useThemedStyles(inputStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const fallbackInputRef = useRef<TextInputInstance>(null)
  const fieldRef = inputRef ?? fallbackInputRef
  const groupRef = useRef<HostInstance>(null)
  // This composer's ✕, which its own held mic may be released over.
  const cancelRef = useRef<HostInstance>(null)
  const { focused: holdsFocus, fieldFocusProps } = useMobileComposerFocus(draftScopeKey)
  const keyboardLeaving = useKeyboardLeaving()
  // The box folds with the keyboard, not when the field lets go of the focus after it.
  const focused = holdsFocus && !keyboardLeaving
  const pickerState = useMobileNativeChatPickerPresentation(
    sessionOptions?.controller.optionPickerRequest
  )
  const files = structured?.files ?? NO_FILES
  const attachmentCount = attachments.length + files.length
  const hidden = useMobileNativeChatHiddenCharacters(draftScopeKey, value, attachmentCount)
  const onWebPaste = mobileNativeChatComposerPasteHandler({
    disabled: disabled || offline || editSession?.locked === true,
    onPasteImages,
    onAttachPastedText: hidden.stripping(structured?.onAttachPastedText)
  })
  // Only a structured chat's sends reach the host's mention context, as on the desktop.
  const mentionBots = useMobileNativeChatMentionBots(!roomMentions && structured !== null)
  const goal = useMobileNativeChatComposerGoalMode(structured, !!editSession, sendSurfaceId)
  const orca = useMobileNativeChatOrcaCommands({
    structured,
    agent,
    sendSurfaceId,
    editing: editSession !== undefined,
    clearDraft: () => onChangeText('')
  })
  const menu = useMobileNativeChatComposerMenu({
    value,
    attached: { draft: draftScopeKey, images: attachments },
    onChangeText: (text) => {
      if (editSession && draftScopeKey) {
        pruneMobileNativeChatDraftSkills(
          draftScopeKey,
          text,
          getNativeChatAgentProfile(agent)?.skillPrefix ?? '/'
        )
      }
      onChangeText(text)
    },
    onPickSkill: (skill, atCommandPosition) => {
      onPickSkill?.({ name: skill.token.slice(1), token: skill.token, path: skill.path })
      if (!editSession) {
        recordMobileNativeChatSkillPick(sendSurfaceId, skill, atCommandPosition)
      }
    },
    refuseCommand: editSession?.refuseCommand ?? orca.refusesPick,
    onPickOrcaCommand: editSession ? undefined : orca.onPickCommand,
    editing: editSession !== undefined,
    goalMode: goal.menu,
    agent,
    structuredCatalog: orca.catalog,
    interactionModeSupported:
      editSession?.interactionModeSupported ??
      sessionOptions?.controller.snapshot.some((entry) => entry.id === 'interactionMode'),
    admitsInteractionMode: (mode) =>
      sessionOptions?.controller.optionSurface?.admits?.('interactionMode', mode) === true,
    onPickInteractionMode: (mode) => sessionOptions?.controller.setOption('interactionMode', mode),
    filePaths,
    roomMentions,
    mentionBots,
    onNeedFiles,
    focused,
    fileReference,
    skillDiscovery,
    onNeedSkills,
    onSlashMenuOpen: structured?.onSlashMenuOpen,
    onSlashMenuDemand: structured?.onSlashMenuDemand,
    stripFieldEdit: hidden.stripEdit,
    focusField: () => fieldRef.current?.focus()
  })
  const suggestions = readOnly ? [] : menu.rows
  const editable = !readOnly && !fieldLocked && !editSession?.locked
  const dictation = useMobileNativeChatComposerDictation({
    draftScopeKey,
    value,
    insertDictation,
    placeCaret: menu.placeCaret
  })
  const delivery = useMobileNativeChatComposerSend({
    sendSurfaceId,
    getSendCompletionGeneration,
    getComposerEditGeneration
  })
  const sending = delivery.sending
  const filesUploading = files.some((file) => file.path === null)
  const micLive = micActive || micStarting === true || micProcessing === true
  // An attachment alone is a valid send (desktop parity), so it rides even with no text.
  // Saving an emptied edit deletes its message.
  const canSend =
    (editSession !== undefined || value.trim().length > 0 || attachmentCount > 0) &&
    !disabled &&
    !sendDisabled &&
    !sending &&
    !isAttaching &&
    !filesUploading &&
    !micLive &&
    sessionOptions?.controller.pendingId == null

  const handleSend = async (
    intent?: MobileNativeChatSendIntent,
    keepFocus = false
  ): Promise<void> => {
    if (
      !canSend ||
      delivery.inFlight() ||
      // Before goal mode too, so an Orca command never becomes an objective.
      orca.consume(value) ||
      goal.consumeBareGoal(value, () => onChangeText(''))
    ) {
      return
    }
    // Raw, not trimmed: the send seam owns the wire trim, and a rejection has
    // to hand the user back exactly what they typed (#14819).
    await delivery.send(
      () => goal.send(onSend, value, intent),
      () => {
        menu.resetCursor()
        // Why: the turn is now the agent's — the keyboard would cover the reply.
        // A rejected send keeps it up so the handed-back draft stays editable.
        if (!editSession && !keepFocus) {
          Keyboard.dismiss()
        }
      }
    )
  }

  const modes = mobileNativeChatComposerModes({
    options: readOnly ? undefined : sessionOptions?.controller,
    structured: structured !== null,
    editing: editSession !== undefined,
    offline,
    goalMenu: readOnly ? undefined : goal.menu,
    goalActive: goal.chip !== null,
    commands: menu.commands,
    contextUsage,
    onSend,
    fieldRef
  })
  const mic = onMicPress ? (
    <MobileNativeChatComposerMic
      {...{ onMicPress, micActive, micStarting, micProcessing, dictationMode }}
      {...{ onMicPressIn, onMicPressOut, cancelRef }}
      targetScope={draftScopeKey}
      disabled={disabled || offline}
      filled
    />
  ) : null
  const dictationFailed = useMobileNativeChatDictationFailed()
  const draftUnsaved = useMobileNativeChatComposerDraftUnsaved(
    draftScopeKey,
    !editSession && !readOnly
  )
  const composerIdle =
    !editSession &&
    value === '' &&
    attachmentCount === 0 &&
    !isAttaching &&
    !micLive &&
    suggestions.length === 0
  // Idle and empty, the composer is one pill; focus, a draft, an attachment, an open picker or a context warning keeps it whole.
  const collapsed =
    composerIdle &&
    !focused &&
    !dictationFailed &&
    !draftUnsaved &&
    pickerState[0] == null &&
    !mobileNativeChatContextNearLimit(modes.context.usage)
  const collapse = useMobileNativeChatComposerCollapse(collapsed)
  const rail = useMobileNativeChatComposerRail(focused && !editSession)
  const fieldPlaceholder =
    goal.placeholder ?? placeholder ?? t('chat.composer.askAnything', 'Ask anything')
  const followUp = goal.sendFollowUp(sendFollowUp)
  const headChord = goal.holdsFollowUp ? undefined : steerHead
  const queuesAlt = !editSession && followUp?.offersChoice === true && followUp.action === 'steer'
  const chordFields = { root: groupRef, value, draftScopeKey, attachmentCount, structured, agent }
  const steerChord = useMobileNativeChatSteerChordPreview({
    ...chordFields,
    snapshot: sessionOptions?.controller.snapshot,
    followUp: editSession ? null : followUp,
    steerHead: editSession ? undefined : headChord,
    pickerOpen: suggestions.length > 0,
    sendAlternate: () => void handleSend({ alternate: true }, true)
  })
  const acceptsSuggestions =
    editable &&
    composerIdle &&
    !disabled &&
    !offline &&
    !sendDisabled &&
    !goal.chip &&
    !shownDictationPreview(dictation.preview)
  const composerPromptSuggestion = acceptsSuggestions && !sending && !stop ? promptSuggestion : null
  useEffect(
    () =>
      watchSuggestionSurface(
        draftScopeKey,
        acceptsSuggestions,
        composerPromptSuggestion ?? undefined
      ),
    [draftScopeKey, acceptsSuggestions, composerPromptSuggestion]
  )
  const content = (
    <View ref={groupRef} testID="native-chat-composer-group">
      <MobileNativeChatComposerSuggestions
        anchorRef={groupRef}
        rows={suggestions}
        onPick={menu.pick}
        onOpenBotChats={menu.openBotChats}
        nestedScrollEnabled={editSession ? true : undefined}
      />
      <View style={styles.composerInset} testID="native-chat-composer-inset">
        {editSession ? null : <MobileNativeChatMcpTray panel={structured?.mcpPanel} />}
        {orca.usageSheet}
        {goal.strip}
        {readOnly ? null : (
          <MobileNativeChatEdgeTabs
            {...{ value, fieldRef, hidden, editSession }}
            onChangeText={(text) => {
              onChangeText(text)
              menu.placeCaret(text.length)
            }}
          />
        )}
        <Animated.View style={[styles.bar, collapse.frame]} testID="native-chat-composer">
          <View
            style={[styles.barContent, collapsed && styles.barContentPill]}
            onLayout={collapse.onContentLayout}
          >
            {collapsed ? null : <MobileNativeChatContextLimitLine {...modes.context} />}
            {collapsed || !draftUnsaved ? null : <MobileNativeChatDraftUnsavedLine />}
            <MobileNativeChatComposerAttachments
              {...{ images: attachments, files, imageSource }}
              onRemoveImage={readOnly || editSession?.locked ? undefined : onRemoveAttachment}
              onRemoveFile={readOnly || editSession?.locked ? undefined : structured?.onRemoveFile}
            />
            <Animated.View style={[collapse.field, collapse.fade]}>
              {collapsed && editable ? <InputFocusBackdrop inputRef={fieldRef} /> : null}
              <MobileNativeChatComposerPromptSuggestionSurface
                ref={fieldRef}
                {...{ collapsed, fieldPlaceholder, mentionBots, draftScopeKey, onWebPaste }}
                promptSuggestion={composerPromptSuggestion}
                onAcceptSuggestion={(text) => {
                  if (text === composerPromptSuggestion && menu.acceptSuggestion(text)) {
                    acceptedSuggestion(draftScopeKey, text)
                  }
                }}
                roomMentions={roomMentions}
                value={menu.display.text}
                skillToken={menu.skillToken}
                onChangeText={menu.onFieldChange}
                onKeyboardSubmit={() => {
                  if (readOnly || menu.submit()) {
                    return
                  }
                  if (editSession || value.trim() !== '' || attachmentCount > 0) {
                    if (queuesAlt) {
                      steerChord.hold.spend()
                    }
                    void handleSend(editSession ? undefined : { alternate: true }, true)
                    return
                  }
                  if (!steerChord.hold.spent()) {
                    // Nothing of its own to send, so the head card goes; the queue decides whether it may.
                    headChord?.run(followUp?.offersChoice === true)
                  }
                }}
                {...fieldFocusProps}
                // Controlled only transiently right after an autocomplete insert.
                selection={menu.pendingSelection ?? undefined}
                dictationPreview={shownDictationPreview(dictation.preview)}
                onSelectionChange={(e) => {
                  dictation.readSelection(menu.dictationAnchor(e))
                  menu.onSelectionChange(e.nativeEvent.selection)
                }}
                editable={editable}
              />
            </Animated.View>
            <View
              style={[inputStyles.actionRow, collapsed && styles.pillActionRow]}
              testID="native-chat-composer-actions"
            >
              <MobileNativeChatDictationLeading
                {...{ micActive, micStarting, micProcessing, cancelRef }}
              >
                <MobileNativeChatComposerAttachButton
                  onAttachImage={onAttachImage}
                  onAttachFiles={structured?.onAttachFiles}
                  structured={structured !== null}
                  isAttaching={isAttaching}
                  field={{ focused, ref: fieldRef }}
                  disabled={disabled || offline}
                  menu={menu}
                  plan={modes.plan}
                  onGoal={modes.onGoal}
                  rail={rail.add}
                />
                {collapsed ? null : (
                  <MobileNativeChatComposerModeRow
                    fade={collapse.fade}
                    {...{ roomReplies, sessionOptions, focused, fieldRef }}
                    title={tuiAgentDisplayName(agent ?? '') ?? undefined}
                    context={modes.context}
                    sendInFlight={sending || isAttaching}
                    picker={pickerState}
                    goalChip={goal.chip}
                  />
                )}
              </MobileNativeChatDictationLeading>
              {editSession ? mic : null}
              {editSession ? (
                <MobileNativeChatEditActions
                  canSave={canSend}
                  saving={sending}
                  onCancel={editSession.cancel}
                  onSave={() => void handleSend()}
                />
              ) : (
                <MobileNativeChatComposerSendSlot
                  {...{ value, draftScopeKey, attachmentCount, followUp, canSend, sending, stop }}
                  {...{ mic, micLive, sendDisabled, steerChord, steerHead: headChord, rail }}
                  attaching={isAttaching || filesUploading || micLive}
                  onSend={(intent, keepFocus) => void handleSend(intent, keepFocus)}
                  onWidth={collapse.onSlotWidth}
                />
              )}
            </View>
          </View>
        </Animated.View>
        {editSession ? null : <MobileSlackMirrorItem />}
      </View>
    </View>
  )
  return (
    <MobileNativeChatComposerAllocation
      anchorRef={groupRef}
      fieldRef={fieldRef}
      hasMenu={suggestions.length > 0}
    >
      {content}
    </MobileNativeChatComposerAllocation>
  )
}
