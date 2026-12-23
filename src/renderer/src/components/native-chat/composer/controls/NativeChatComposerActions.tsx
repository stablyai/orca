import { NativeChatComposerDraftNotSavedIcon } from '../../drafts/NativeChatComposerDraftNotSavedIcon'
import { NativeChatRoomContext } from '../../native-chat-room-context'
import { memo, useContext } from 'react'
import { ArrowUp, CircleStop, CornerDownRight, ListEnd, Loader2, Save, Square } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ShortcutKeyCombo } from '@/components/ui/ShortcutKeyCombo'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { NativeChatFollowUpBehavior } from '../../../../../../shared/native-chat/input/composer/native-chat-follow-up-behavior'
import {
  formatNativeChatSendShortcutKeys,
  getNativeChatAlternateAriaKeyShortcuts,
  getNativeChatAlternateShortcutLabel,
  getNativeChatSendAriaKeyShortcuts,
  nativeChatSendShortcut
} from '../../../../../../shared/native-chat/input/composer/native-chat-send-shortcut'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../shared/native-chat/input/native-chat-session-options'
import { NativeChatComposerPlanChip, useNativeChatPlanMode } from './NativeChatComposerPlanChip'
import {
  NativeChatComposerToolbar,
  type NativeChatComposerControl
} from './NativeChatComposerToolbar'
import { NativeChatSessionOptionPickers } from '../../session/options/controls/NativeChatSessionOptionPickers'
import type { NativeChatHarnessSwitchControl } from '../../session/options/structured/use-native-chat-harness-switch'
import { NativeChatComposerPermissionPicker } from '../../session/options/controls/NativeChatPermissionModePicker'
import { NativeChatComposerGoalChip } from './NativeChatComposerGoalChip'
import { NativeChatComposerPrimaryButton } from './NativeChatComposerPrimaryButton'
import { NativeChatAttachButton } from './NativeChatAttachButton'
import { NativeChatDictationButton } from './NativeChatDictationButton'
import { NativeChatContextUsageRing } from '../../usage/NativeChatContextUsageRing'
import type { NativeChatContextUsageSummary } from '../../../../../../shared/native-chat/native-chat-context-usage-summary'
import type { NativeChatOptionPickerRequest } from '../../session/options/controls/native-chat-option-picker-request'
import type { NativeChatSteerChordPreview } from '../../../../../../shared/native-chat/input/composer/use-native-chat-steer-chord-preview'

export type NativeChatComposerActionsProps = {
  editSession?: { cancel: () => void; saveBlockedReason?: string }
  attachDisabled: boolean
  dictationDisabled: boolean
  sendDisabled: boolean
  /** The id of the line saying why Save is disabled, which the message box also points to. */
  saveReasonId?: string
  /** Shown on the disabled send button: what the user can do to send. */
  sendBlockedReason?: string | null
  /** Send was taken and is still going out: the button shows it working. */
  sendPending?: boolean
  /** Storage refused this draft; it is held in memory only. */
  draftNotSaved?: boolean
  isWorking: boolean
  /** The draft holds text or images: while the agent works, Send takes Stop's place. */
  hasDraft?: boolean
  /** While the agent works: what Cmd/Ctrl+Enter would do instead of a plain send, when it differs. */
  alternateSend?: NativeChatFollowUpBehavior
  /** This client's Stop request is in flight: the Stop control is disabled and says so. */
  isStopping?: boolean
  isDictating: boolean
  isDictationHoldMode: boolean
  onAttach: () => void
  onDictationToggle: () => void
  onDictationHoldStart: () => void
  onDictationHoldEnd: () => void
  onSend: () => void
  /** Cmd/Ctrl is held: Send names, and a click runs, what Cmd/Ctrl+Enter would do. */
  steerPreview?: NativeChatSteerChordPreview | null
  /** Sending into the running turn cancels it first: mid-turn steer previews read Interrupt & send. */
  steerInterrupts?: boolean
  onSteerPreview?: () => void
  onStop?: () => void
  sessionOptionsSurface: SessionOptionsSurface | null
  sessionOptionsSnapshot: SessionOptionDescriptor[]
  sessionOptionsPickerRequest?: NativeChatOptionPickerRequest | null
  harnessSwitch?: NativeChatHarnessSwitchControl | null
  focusComposer?: () => void
  /** Present while the composer is in goal mode; the chip calls it to leave. */
  onExitGoalMode?: () => void
  /** Absent until the session has reported or the transcript can estimate. */
  contextUsage?: NativeChatContextUsageSummary | null
  /** The chat's agent, whose permission modes the picker describes. */
  agent?: string
  /** A launch prompt: dictation is its only control; launching is the panel's. */
  launchPrompt?: boolean
}

// Memoized: typing re-renders the composer per keystroke, and these controls rarely change with it.
export const NativeChatComposerActions = memo(function NativeChatComposerActions({
  editSession,
  attachDisabled,
  dictationDisabled,
  sendDisabled,
  saveReasonId,
  sendBlockedReason,
  sendPending = false,
  draftNotSaved,
  isWorking,
  hasDraft = false,
  alternateSend,
  isStopping = false,
  isDictating,
  isDictationHoldMode,
  onAttach,
  onDictationToggle,
  onDictationHoldStart,
  onDictationHoldEnd,
  onSend,
  steerPreview = null,
  steerInterrupts = false,
  onSteerPreview,
  onStop,
  sessionOptionsSurface,
  sessionOptionsSnapshot,
  sessionOptionsPickerRequest,
  harnessSwitch,
  onExitGoalMode,
  contextUsage,
  focusComposer,
  agent,
  launchPrompt = false
}: NativeChatComposerActionsProps): React.JSX.Element {
  const t = useTranslate()
  useUiLanguageRevision()
  const sendShortcut = useAppStoreKey('settings', nativeChatSendShortcut)
  const platform = getShortcutPlatform()
  const sendAriaShortcuts = getNativeChatSendAriaKeyShortcuts(sendShortcut, platform)
  const alternateAriaShortcuts = getNativeChatAlternateAriaKeyShortcuts(sendShortcut, platform)
  const alternateShortcut = getNativeChatAlternateShortcutLabel(sendShortcut, platform)
  const saveReason =
    editSession && sendDisabled && saveReasonId ? editSession.saveBlockedReason : undefined
  const room = useContext(NativeChatRoomContext)
  const roomReplies = room?.replies
  const mode = useNativeChatPlanMode({
    surface: sessionOptionsSurface,
    snapshot: sessionOptionsSnapshot,
    focusComposer
  })
  // Like Enter, a typed draft sends while the agent works; Esc still stops.
  const stops = isWorking && !hasDraft
  const handleCriticalAction = (event: React.MouseEvent<HTMLButtonElement>): void => {
    // Ignore a double-click’s second press after Send becomes Stop so it cannot cancel the newly started turn.
    if (event.detail > 1) {
      return
    }
    if (stops) {
      onStop?.()
    } else {
      onSend()
    }
  }
  const sendReason = stops ? null : (sendBlockedReason ?? null)
  const alternateHint =
    !stops && alternateSend
      ? alternateSend === 'steer'
        ? steerInterrupts
          ? t(
              'components.native-chat.composer.alternateInterruptHint',
              '{{shortcut}} to interrupt & send',
              { shortcut: alternateShortcut }
            )
          : t('components.native-chat.composer.alternateSteerHint', '{{shortcut}} to steer', {
              shortcut: alternateShortcut
            })
        : t('components.native-chat.composer.alternateQueueHint', '{{shortcut}} to queue', {
            shortcut: alternateShortcut
          })
      : null
  const showSendShortcut = !stops && !editSession && !sendReason && !sendDisabled
  const sendHint =
    sendReason ??
    (showSendShortcut ? (
      <span className="flex flex-col gap-0.5">
        <span className="flex items-center gap-1.5">
          <span>{t('components.native-chat.composer.send', 'Send')}</span>
          <ShortcutKeyCombo
            size="compact"
            onFill
            keys={formatNativeChatSendShortcutKeys(sendShortcut, platform)}
          />
        </span>
        {alternateHint ? <span className="text-background/75">{alternateHint}</span> : null}
      </span>
    ) : (
      alternateHint
    ))
  const interruptsPreview =
    steerInterrupts && isWorking && (steerPreview === 'steer' || steerPreview === 'steer-queued')
  const steerPreviewLabel =
    steerPreview === 'queue'
      ? t('components.native-chat.composer.previewQueue', 'Queue')
      : interruptsPreview
        ? t('components.native-chat.queuedMessages.interrupt', 'Interrupt & send')
        : steerPreview === 'steer'
          ? t('components.native-chat.composer.previewSteer', 'Steer')
          : t('components.native-chat.composer.previewSteerQueued', 'Steer queued')
  const sendButton = editSession ? (
    <Button
      type="button"
      variant="composer-primary"
      size="sm"
      aria-label={t('components.native-chat.queuedMessages.save', 'Save')}
      aria-keyshortcuts={sendDisabled ? undefined : sendAriaShortcuts}
      aria-describedby={saveReason ? saveReasonId : undefined}
      className="group-data-[terminal=true]/toolbar:size-8 pointer-coarse:group-data-[terminal=true]/toolbar:size-10"
      disabled={sendDisabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={handleCriticalAction}
    >
      <span data-composer-primary-label>
        {t('components.native-chat.queuedMessages.save', 'Save')}
      </span>
      <span data-composer-primary-icon aria-hidden="true" className="hidden">
        <Save className="size-4" />
      </span>
    </Button>
  ) : (
    <NativeChatComposerPrimaryButton
      data-native-chat-critical-action={stops ? 'stop' : undefined}
      focusComposer={focusComposer}
      aria-label={
        stops
          ? isStopping
            ? t('components.native-chat.status.stopping', 'Stopping…')
            : t('components.native-chat.stop', 'Stop the agent')
          : (sendReason ?? t('components.native-chat.composer.send', 'Send'))
      }
      disabled={sendDisabled || (stops && isStopping)}
      aria-keyshortcuts={!stops && !sendDisabled ? sendAriaShortcuts : undefined}
      onClick={handleCriticalAction}
      variant={stops ? 'composer-secondary' : 'composer-primary'}
    >
      {stops ? (
        <Square className="size-3.5 fill-current" />
      ) : sendPending ? (
        <Loader2 className="size-4 animate-spin" />
      ) : (
        <ArrowUp className="size-4" />
      )}
    </NativeChatComposerPrimaryButton>
  )

  const attach = <NativeChatAttachButton disabled={attachDisabled} onAttach={onAttach} />
  const dictation = (
    <NativeChatDictationButton
      disabled={dictationDisabled}
      isDictating={isDictating}
      isHoldMode={isDictationHoldMode}
      onToggle={onDictationToggle}
      onHoldStart={onDictationHoldStart}
      onHoldEnd={onDictationHoldEnd}
    />
  )
  if (launchPrompt) {
    return <div className="flex items-center text-muted-foreground">{dictation}</div>
  }

  const left: NativeChatComposerControl[] = [
    { id: 'attach', priority: 6, content: attach },
    ...(roomReplies ? [{ id: 'room-replies', priority: 6, content: roomReplies }] : []),
    {
      id: 'permissions',
      priority: 5,
      content: (
        <NativeChatComposerPermissionPicker
          surface={sessionOptionsSurface}
          snapshot={sessionOptionsSnapshot}
          {...(agent ? { agent } : {})}
          switchAgent={harnessSwitch?.pendingSwitch?.agent}
        />
      )
    },
    ...(mode
      ? [
          {
            id: 'plan',
            priority: 4,
            content: <NativeChatComposerPlanChip control={mode} />,
            overflow: (close: () => void) => (
              <NativeChatComposerPlanChip control={mode} onExit={close} />
            )
          }
        ]
      : []),
    ...(onExitGoalMode
      ? [
          {
            id: 'goal',
            priority: 4,
            // Same as Plan: leaving via the focused chip must put the caret back in the box.
            content: (
              <NativeChatComposerGoalChip
                onExit={() => {
                  onExitGoalMode()
                  focusComposer?.()
                }}
              />
            ),
            overflow: (close: () => void) => (
              <NativeChatComposerGoalChip
                onExit={() => {
                  onExitGoalMode()
                  focusComposer?.()
                  close()
                }}
              />
            )
          }
        ]
      : [])
  ]
  const right: NativeChatComposerControl[] = [
    {
      id: 'model',
      content: (
        <NativeChatSessionOptionPickers
          surface={sessionOptionsSurface}
          snapshot={sessionOptionsSnapshot}
          isWorking={isWorking}
          pickerRequest={sessionOptionsPickerRequest}
          harnessSwitch={harnessSwitch}
          {...(agent ? { agent } : {})}
          focusComposer={focusComposer}
        />
      )
    },
    ...(contextUsage || room?.holdsContextUsage
      ? [
          {
            id: 'context',
            // A room's ring holds its place: folding it away would move it, or leave an empty menu.
            priority: room?.holdsContextUsage ? undefined : 0,
            content: contextUsage ? (
              <NativeChatContextUsageRing usage={contextUsage} />
            ) : (
              <span aria-hidden className="size-7 pointer-coarse:size-11" />
            )
          }
        ]
      : []),
    { id: 'dictation', priority: 2, content: dictation },
    ...(draftNotSaved
      ? [{ id: 'draft', priority: 1, content: <NativeChatComposerDraftNotSavedIcon shown /> }]
      : []),
    ...(editSession
      ? [
          {
            id: 'cancel',
            priority: 3,
            content: (
              <Button type="button" variant="ghost" size="sm" onClick={editSession.cancel}>
                {t('common.cancel', 'Cancel')}
              </Button>
            )
          }
        ]
      : [])
  ]
  const toolbar = (
    <NativeChatComposerToolbar
      left={left}
      focusComposer={focusComposer}
      right={right}
      primary={
        steerPreview && !editSession && (steerPreview === 'steer-queued' || !sendDisabled) ? (
          <NativeChatComposerPrimaryButton
            data-native-chat-steer-preview={steerPreview}
            aria-label={steerPreviewLabel}
            aria-keyshortcuts={alternateAriaShortcuts}
            onClick={(event) => {
              // As Send: the action can change between a double-click's presses (Steer, then Steer queued).
              if (event.detail <= 1) {
                onSteerPreview?.()
              }
            }}
          >
            {steerPreview === 'queue' ? (
              <ListEnd className="size-4" />
            ) : interruptsPreview ? (
              <CircleStop className="size-4" />
            ) : (
              <CornerDownRight className="size-4" />
            )}
          </NativeChatComposerPrimaryButton>
        ) : sendHint ? (
          <Tooltip>
            <TooltipTrigger asChild>
              {/* A disabled button gets no pointer events, so the wrapper carries the hover. */}
              <span className="inline-flex">{sendButton}</span>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {sendHint}
            </TooltipContent>
          </Tooltip>
        ) : (
          sendButton
        )
      }
    />
  )
  if (!saveReason) {
    return toolbar
  }
  // Its own line above the toolbar, ending at Save, so narrow columns never push Cancel aside.
  return (
    <>
      <p id={saveReasonId} className="w-full text-right text-xs text-muted-foreground">
        {saveReason}
      </p>
      {toolbar}
    </>
  )
})
