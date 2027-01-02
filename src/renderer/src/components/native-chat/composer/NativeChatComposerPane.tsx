import { useNativeChatComposerEditSession } from '../queue/editing/use-native-chat-composer-edit-session'
import { useNativeChatComposerNotice } from './controls/use-native-chat-composer-notice'
import { useNativeChatMobileHoldNotice } from '../host-access/use-native-chat-mobile-hold-notice'
import { useTerminalChatOrcaAway } from '../host-access/use-native-chat-host-outage-notice'
import { showOrcaAwayNow } from '@/runtime/orca-away/orca-away-status'
import { forwardRef, useCallback, useContext, useLayoutEffect, useRef } from 'react'
import { NativeChatMarkdownImageOwnerContext } from '../media/images/native-chat-markdown-image-owner'
import { useNativeChatComposerCaret } from './editor/use-native-chat-composer-caret'
import { useNativeChatComposerInterrupt } from './submit/use-native-chat-composer-interrupt'
import { useNativeChatEscapeStop } from './submit/use-native-chat-escape-stop'
import { useNativeChatContextUsageSummary } from '../usage/use-native-chat-context-usage-summary'
import { useNativeChatDraft } from '../drafts/use-native-chat-draft'
import { useNativeChatDraftEvents } from './editor/use-native-chat-draft-events'
import { useNativeChatComposerRecall } from '../drafts/use-native-chat-composer-recall'
import { useNativeChatLaunchDraftAdoption } from '../drafts/use-native-chat-launch-draft-adoption'
import { useNativeChatComposerMentions } from '../native-chat-composer-room'
import { NativeChatComposerRoomProvider } from '../NativeChatComposerRoomProvider'
import { NativeChatComposerDetails, useWorkspaceProps } from './controls/NativeChatComposerDetails'
import { NativeChatComposerField } from './editor/NativeChatComposerField'
import { useNativeChatComposerAttachments } from '../attachments/chips/use-native-chat-composer-attachments'
import { nativeChatComposerSendState } from './submit/native-chat-composer-send-state'
import { useNativeChatSteerChordPreview } from './controls/use-native-chat-steer-chord-preview'
import { useNativeChatComposerHandle } from './editor/use-native-chat-composer-handle'
import { useNativeChatFileDrops } from '../attachments/intake/use-native-chat-file-drops'
import { useNativeChatComposerKeyDown } from './editor/use-native-chat-composer-keydown'
import { useNativeChatSendLifecycle } from '../session/terminal/send/use-native-chat-send-lifecycle'
import { useNativeChatComposerSessionOptions } from './controls/use-native-chat-composer-session-options'
import * as Dictation from './editor/use-native-chat-dictation'
import type { ImeDeferredSubmission } from './editor/use-deferred-ime-clear'
import { useNativeChatPtyComposerSend } from './submit/use-native-chat-pty-composer-send'
import { useNativeChatStructuredComposerSend } from './submit/use-native-chat-structured-composer-send'
import { useImeEnterGestureOwnership } from '@/lib/text-input/ime/ime-composition-keyboard-event'
import { useNativeChatComposerAppMenuSelection } from './focus/use-native-chat-composer-app-menu-selection'
import { useNativeChatComposerSubmit } from './submit/use-native-chat-composer-submit'
import { useNativeChatSideChatNotices } from './pickers/use-native-chat-side-chat-command'
import { useNativeChatComposerCommandPicker } from './pickers/use-native-chat-composer-command-picker'
import { useUploadNotices as useUp } from '../attachments/uploads/native-chat-upload-refusal-copy'
import { getRuntimeTargetHostId } from '@/runtime/rpc/targets/runtime-client-target'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import type * as C from './native-chat-composer-types'
import type { NativeChatComposerHandle as ComposerHandle } from '@/store/native-chat/mounted-composers/native-chat-composer-handle'

/** Send through the chat’s structured transport or verified PTY route, with agent-aware autocomplete and image handling. */
export const NativeChatComposerPane = forwardRef<ComposerHandle, C.NativeChatComposerProps>(
  function NativeChatComposerPane(
    {
      terminalTabId,
      room,
      editSession,
      paneKey,
      draftScopeKey = paneKey,
      targetPtyId,
      agent,
      canSend = true,
      unavailableHint,
      isWorking = false,
      isStopping = false,
      afterStop,
      onStop,
      escapeStops = true,
      turnId,
      onOptimisticSend,
      optimisticSendOutcome,
      onOptimisticSendCanceled,
      onSlashCommand,
      onSubmitted,
      answerCommandLocally,
      onSwitchToTerminal,
      launchSeed,
      structuredTransport,
      steerHead,
      editNewestQueued,
      recallSource,
      inputOwnedByCard = false,
      notices: chatNotices,
      workspacePending: pending = false,
      launchPrompt
    },
    ref
  ): React.JSX.Element {
    // Own drafts and attachments by pane/conversation so reconnect PTY replacement and UI mode changes cannot discard unsent input.
    const imeEnterGesture = useImeEnterGestureOwnership()
    const composingSubmissionRef = useRef<ImeDeferredSubmission | null>(null)
    const { draft, setDraft, flushDraftAppends } = useNativeChatDraft(
      draftScopeKey,
      imeEnterGesture.isComposing
    )
    const caretState = useNativeChatComposerCaret(draftScopeKey, draft.length)
    const { caret, setCaret, activeSuggestion, setActiveSuggestion } = caretState
    const onCaret = launchPrompt?.toolbar?.onCaret
    useLayoutEffect(() => onCaret?.(draft, caret), [onCaret, draft, caret])
    useNativeChatLaunchDraftAdoption({
      terminalTabId,
      agent,
      launchSeed,
      draft,
      setDraft,
      setCaret
    })
    const chatPtyId = structuredTransport ? null : targetPtyId
    const orcaAway = useTerminalChatOrcaAway(chatPtyId)
    const mobileHold = useNativeChatMobileHoldNotice(chatPtyId, canSend)
    const { notices, setNotice } = useNativeChatComposerNotice(
      chatNotices,
      orcaAway?.notice ?? mobileHold,
      draftScopeKey,
      draft
    )
    const { textareaRef } = useNativeChatComposerAppMenuSelection(imeEnterGesture.isComposing)
    const recall = useNativeChatComposerRecall({
      draft,
      source: recallSource,
      inputRef: textareaRef,
      scopeKey: draftScopeKey
    })
    const { cancelPendingSends, trackPendingSend } = useNativeChatSendLifecycle(
      terminalTabId,
      targetPtyId,
      onOptimisticSendCanceled,
      {
        inputOwnedByCard,
        onPendingSendRetired: optimisticSendOutcome?.reject,
        onPendingSendUncertain: optimisticSendOutcome?.rejectUncertain,
        onPendingSendAbandoned: optimisticSendOutcome?.returnToComposer
      }
    )

    // Why inputOwnedByCard: the hidden field can still hold keyboard focus for a frame.
    const [hasPty, disabled] = structuredTransport
      ? [true, !canSend || unavailableHint !== undefined]
      : [targetPtyId !== null, targetPtyId === null || !canSend || inputOwnedByCard]
    const attachDisabled =
      disabled ||
      (structuredTransport?.runtime === 'remote' &&
        structuredTransport.sessionPending === true &&
        !structuredTransport.attachmentStagingScope)

    const { picker, orcaCommands, sideChat, sideChatOpening, sideChatSent } =
      useNativeChatComposerCommandPicker({
        mode: editSession ? 'edit' : launchPrompt || pending ? 'launch' : undefined,
        agent,
        terminalTabId,
        draftScopeKey,
        draft,
        caret,
        recalledFromHistory: recall.active,
        disabled,
        isComposing: imeEnterGesture.isComposing,
        room,
        structuredTransport,
        editor: { textareaRef, setDraft, setCaret, setActiveSuggestion },
        setNotice
      })
    const { completeItem } = picker
    const mentions = useNativeChatComposerMentions(room, draft, picker, {
      terminalTabId,
      structuredWorktreeId: structuredTransport?.worktreeId,
      caret,
      notices,
      setActiveSuggestion
    })

    const resolveTarget = useCallback(
      () => (targetPtyId ? { ptyId: targetPtyId } : null),
      [targetPtyId]
    )

    const acceptsImages = structuredTransport?.acceptsImages !== false
    const attachments = useNativeChatComposerAttachments({
      attachmentScopeKey: draftScopeKey,
      allowWithoutTarget: Boolean(structuredTransport),
      acceptsImages,
      imageReferences: Boolean(structuredTransport),
      caret,
      disabled,
      isComposing: imeEnterGesture.isComposing,
      resolveTarget,
      textareaRef,
      setCaret,
      setDraft,
      setNotice
    })
    const { imageAttachments, attachResolvedPaths, clearImageAttachments } = attachments
    const imageOwner = useContext(NativeChatMarkdownImageOwnerContext)
    const up = useUp(draftScopeKey, draft, attachments, mentions, textareaRef, structuredTransport)

    const fileDrops = useNativeChatFileDrops({
      paneKey,
      draftScopeKey,
      targetPtyId,
      structuredTransport,
      terminalTabId,
      structuredWorktreeId: structuredTransport?.worktreeId,
      structuredSession: structuredTransport,
      disabled,
      attachResolvedPaths,
      pendingChips: attachments.pendingChips,
      // Terminal chats send images separately and have no inline image reference to place.
      scopeEditor: structuredTransport ? attachments.scopeEditor : undefined,
      imageSlot: acceptsImages && !editSession && !launchPrompt,
      setNotice
    })

    const localHandle = useRef<ComposerHandle>(null)
    const root = useRef<HTMLDivElement>(null)
    const handlePasteEvent = useNativeChatComposerHandle(localHandle, {
      resend: (text, imagePaths) => !structuredTransport && sendPty({ text, imagePaths }),
      attachmentScopeKey: draftScopeKey,
      acceptsImages,
      textareaRef,
      isComposing: imeEnterGesture.isComposing,
      caret,
      setDraft,
      setCaret,
      setActiveSuggestion,
      targetKey: JSON.stringify([
        paneKey,
        targetPtyId,
        structuredTransport?.sessionId,
        structuredTransport?.worktreeId,
        structuredTransport?.runtimeEnvironmentId
      ]),
      agent,
      disabled,
      resolveAttachmentOwner: fileDrops.resolveAttachmentOwner,
      attachCopiedFiles: fileDrops.attachExternalPaths,
      captureCopiedFiles: fileDrops.captureCopiedFiles,
      captureExternalPaths: fileDrops.captureExternalPaths,
      beginPendingImageAttachment: attachments.beginPendingImageAttachment,
      // Settles into the scope cache, which outlives a composer a prompt card unmounted.
      resolvePendingImageAttachment: attachments.pendingChips.resolve,
      revealPendingImageAttachment: attachments.revealPendingImageAttachment,
      dropPendingImageAttachment: attachments.dropPendingImageAttachment,
      pastedTextEditor: structuredTransport ? attachments.scopeEditor : null,
      setNotice
    })

    // What option commands and PTY sends share to reach, and read, the agent's input line.
    const ptyCommandTarget = {
      agent,
      disabled,
      resolveTarget,
      onSlashCommand,
      onSubmitted,
      readTerminalDraft: launchSeed?.readTerminalDraft
    }
    const sessionOptions = useNativeChatComposerSessionOptions({
      ...ptyCommandTarget,
      terminalTabId,
      targetPtyId,
      onSwitchToTerminal,
      paneKey,
      structuredTransport
    })

    // What every send does to the box once it takes the draft.
    const draftEdits = { setDraft, setCaret, clearSkillOrigin: picker.clearSkillOrigin }
    const sendStructured = useNativeChatStructuredComposerSend({
      agent,
      draftScopeKey,
      imageAttachments,
      structuredTransport,
      isComposing: imeEnterGesture.isComposing,
      composingSubmissionRef,
      classifySend: picker.classifySend,
      ...draftEdits
    })

    const ptyCommandRouting = {
      draftScopeKey,
      ...ptyCommandTarget,
      ...sessionOptions.ptyCommandRouting,
      answerCommandLocally,
      trackPendingSend,
      ...draftEdits,
      clearImageAttachments,
      setNotice
    }
    const sendPty = useNativeChatPtyComposerSend({
      ...ptyCommandRouting,
      draft,
      imageAttachments,
      launchDraft: launchSeed?.launchDraft,
      launchDraftResolved: launchSeed?.launchDraftResolved === true,
      classifySend: picker.classifySend,
      onOptimisticSend,
      optimisticSendOutcome,
      terminalTabId
    })
    const { goalMode, ...submission } = useNativeChatComposerSubmit({
      agent,
      textareaRef,
      structuredTransport,
      draftScopeKey,
      draft,
      caret,
      imageAttachments,
      disabled,
      ...mentions.submitHold,
      ...orcaAway?.submitHold,
      preparingDrop: fileDrops.preparingDrop,
      sendPty,
      sendStructured,
      submitEmpty: launchPrompt?.onEmptySubmit,
      orcaCommands: pending || launchPrompt ? undefined : orcaCommands,
      setDraft,
      setCaret
    })

    const sideChatWaits = !pending && !launchPrompt && !editSession && sideChatOpening(draft)
    const shownNotices = useNativeChatSideChatNotices(up.notices, sideChatWaits)
    const { sendHeld, ...sendButton } = nativeChatComposerSendState({
      agent,
      draft,
      messageDelivery: submission.messageDelivery,
      imageAttachments,
      pastedTextSaving: attachments.pastedTextSaving,
      preparingDrop: fileDrops.preparingDrop,
      disabled,
      structuredTransport,
      editSession,
      isWorking,
      canStop: hasPty && onStop !== undefined,
      orcaCommand: submission.orcaCommand,
      goalMode: goalMode.active,
      ...mentions.sendHold,
      ...orcaAway?.sendHold,
      sideChatOpening: sideChatWaits,
      sideChatSent: !pending && !launchPrompt && sideChatSent(draft)
    })

    const { send, chooseEditItem, fieldOverrides, dispatchPickerCommand } =
      useNativeChatComposerEditSession({
        editSession,
        root,
        handle: localHandle,
        ref,
        draftScopeKey,
        agent,
        disabled,
        sendHeld,
        steerHead,
        ...picker,
        structuredTransport,
        sendStructured,
        ptyCommandRouting: { ...ptyCommandRouting, setActiveSuggestion, textareaRef },
        setNotice,
        submission: { ...submission, goalActive: goalMode.active }
      })

    const interrupt = useNativeChatComposerInterrupt({
      inert: inputOwnedByCard,
      cancelPendingSends,
      isWorking,
      onStop,
      resolveTarget
    })
    const { escapeStopArmed, pressEscape } = useNativeChatEscapeStop({
      canStop: isWorking && !isStopping && !inputOwnedByCard && hasPty && !!onStop && escapeStops,
      turnKey: JSON.stringify([draftScopeKey, turnId]),
      interrupt
    })

    const open = mentions.autocomplete.mode !== 'none'
    const steerChord = useNativeChatSteerChordPreview(root, sendButton, steerHead, send, open)

    const sendDraft: typeof send = (intent) => (up.clearRefusals(), send(intent))
    const handleKeyDown = useNativeChatComposerKeyDown({
      inputRef: textareaRef,
      autocomplete: mentions.autocomplete,
      mentionFiles: mentions.listed,
      completeMention: mentions.chooseMention,
      mentionKey: mentions.handleKey,
      activeSuggestion,
      draft,
      recall: editSession ? undefined : recall.recall,
      isComposing: imeEnterGesture.isComposing,
      completePickerItem: editSession ? chooseEditItem : goalMode.interceptPick(completeItem),
      // Like an edit, a drop awaiting its first chip may complete text but cannot dispatch it.
      dispatchPickerCommand:
        editSession || fileDrops.preparingDrop
          ? chooseEditItem
          : (item) =>
              // Completed, not run: the command waits in the box until Orca is back.
              showOrcaAwayNow()
                ? completeItem(item)
                : goalMode.interceptPick(orcaCommands.interceptPick(dispatchPickerCommand))(item),
      dismissPicker: picker.dismiss,
      interrupt: editSession?.cancel ?? (escapeStops ? pressEscape : undefined),
      send: sendDraft,
      hasAttachments: imageAttachments.length > 0 || fileDrops.preparingDrop,
      ...(!editSession && steerHead ? { steerHead } : {}),
      editNewestQueued,
      ...sendButton,
      onPageEscape: launchPrompt?.toolbar?.onEscape,
      chordHold: steerChord.hold,
      setActiveSuggestion: mentions.navigateSuggestion,
      setDraft,
      setCaret
    })

    const draftEvents = useNativeChatDraftEvents({
      draft,
      setDraft,
      setCaret,
      setActiveSuggestion,
      handleDraftOrCaretChange: picker.handleDraftOrCaretChange,
      flushDraftAppends,
      flushPendingAttachments: attachments.flushPendingAttachments
    })

    const workspace = useWorkspaceProps(terminalTabId, structuredTransport, isWorking)
    const workspaceFooter =
      editSession || launchPrompt ? undefined : <NativeChatComposerDetails {...workspace} />
    const dict = Dictation.useNativeChatDictation(textareaRef, disabled)
    const contextUsage = useNativeChatContextUsageSummary(structuredTransport)
    const executionHostId = structuredTransport
      ? structuredTransport.runtimeEnvironmentId
        ? toRuntimeExecutionHostId(structuredTransport.runtimeEnvironmentId)
        : LOCAL_EXECUTION_HOST_ID
      : imageOwner?.runtimeContext
        ? getRuntimeTargetHostId(imageOwner.runtimeContext.target)
        : undefined
    const hasNotices = shownNotices.length > 0
    useLayoutEffect(() => {
      const sibling = root.current?.parentElement
      if (sibling?.hasAttribute('data-native-chat-composer-dock-sibling')) {
        sibling.toggleAttribute('data-composer-has-notices', hasNotices)
      }
    }, [hasNotices])
    return (
      <div
        ref={root}
        data-native-chat-composer-scope={draftScopeKey}
        data-composer-has-notices={hasNotices ? '' : undefined}
      >
        <NativeChatComposerRoomProvider mentions={mentions} uploadCtx={up.uploadCtx}>
          <NativeChatComposerField
            {...{ draftScopeKey, textareaRef, sideChat, draft, disabled, hasPty, canSend }}
            positionTarget={editSession ? undefined : terminalTabId}
            placeholderHint={unavailableHint}
            idleHint={afterStop ? undefined : mentions.hint}
            autocomplete={mentions.autocomplete}
            mentionFiles={mentions.listed}
            activeSuggestion={mentions.activeIndex ?? activeSuggestion}
            notices={shownNotices}
            numberImages={Boolean(structuredTransport)}
            acceptsImages={acceptsImages}
            attachmentEnvironmentId={structuredTransport?.runtimeEnvironmentId ?? undefined}
            terminalHost={structuredTransport ? undefined : imageOwner?.runtimeContext}
            {...sendButton}
            {...{
              isWorking,
              isStopping,
              escapeStopArmed,
              afterStop,
              attachDisabled,
              imeEnterGesture
            }}
            composingSubmissionRef={composingSubmissionRef}
            {...Dictation.nativeChatDictationFieldProps(dict)}
            {...draftEvents}
            onHoverMentionOption={mentions.navigateSuggestion}
            onKeyDown={handleKeyDown}
            onPaste={handlePasteEvent}
            pickerListboxId={picker.listboxId}
            onChoosePickerItem={(item) =>
              item.kind === 'command' && item.orcaOwned && showOrcaAwayNow()
                ? completeItem(item)
                : goalMode.interceptPick(orcaCommands.interceptPick(completeItem))(item)
            }
            goalMode={goalMode}
            onRetrySkills={picker.retrySkills}
            onChooseMentionFile={mentions.chooseMention}
            onRemoveImageAttachment={attachments.removeImageAttachment}
            onAttach={fileDrops.pickAttachments}
            {...{ onSend: sendDraft, steerPreview: steerChord.preview }}
            onSteerPreview={steerChord.runPreview}
            onStop={interrupt}
            sessionOptionsSurface={sessionOptions.surface}
            sessionOptionsSnapshot={sessionOptions.snapshot}
            sessionOptionsPickerRequest={structuredTransport?.optionPickerRequest ?? null}
            harnessSwitch={structuredTransport?.harnessSwitch ?? null}
            executionHostId={executionHostId}
            {...{ agent, launchPrompt, workspaceFooter, imageAttachments, contextUsage }}
            {...fieldOverrides}
          />
        </NativeChatComposerRoomProvider>
      </div>
    )
  }
)
