import { useEffect, useRef, useState } from 'react'
import { ActivityIndicator, Keyboard, Pressable, Text, View, type HostInstance } from 'react-native'
import {
  ArrowDown,
  ArrowDownUp,
  ArrowUp,
  Check,
  GitMerge,
  GitPullRequest,
  Sparkles,
  type LucideIcon
} from 'lucide-react-native'
import { radii, spacing, type, typography } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { composerInputStylesSheet } from '../../components/composer-input/composer-input-styles'
import { KEYBOARD_COMMIT_BAR_CLEARANCE } from '../changes/mobile-source-control-screen-state'
import type { MobileSourceControlState } from '../use-mobile-source-control-state'
import type { MobileSourceControlPrimaryAction } from '../workflows/mobile-source-control-primary-action'
import { AgentLaunchNotice } from '../../agents/presentation/AgentLaunchNotice'
import { ReadFirst } from '../../components/bottom-drawer/ReadFirst'
import { usePressOnce } from '../../components/bottom-drawer/second-tap-guard'
import { RailMainAction } from '../../components/nav-bar/RailMainAction'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import {
  SheetPrimaryButton,
  sheetPrimaryButtonStylesSheet
} from '../../components/sheets/SheetPrimaryButton'
import { MobilePendingButton } from '../../components/controls/MobilePendingButton'
import { useNavRail } from '../../layout/nav-rail'
import type { MobileMergeConfirm } from './use-mobile-source-control-next-step'
import {
  saysAgentLaunch,
  type MobileAgentLaunchAvailability
} from '../../session/agent-launch/mobile-agent-launch-availability'
import type { PrAiTriageLaunchNotice } from '../review/agent-launch/use-mobile-pr-ai-triage'
import type {
  MobileNextStepBarView,
  MobileNextStepIcon,
  MobileNextStepTone
} from './mobile-source-control-next-step'
import { stylesSheet } from '../mobile-source-control-styles'
import { MotionView } from '../../components/motion/css-transition'
import { useKeyboardFollow } from '../../components/motion/keyboard-follow'
import { useWindowBottomKeyboardHeight } from '../../platform/keyboard/use-window-bottom-keyboard-height'
import { useKeyboardPersistingTaps } from '../../platform/keyboard/keyboard-persisting-taps'
import { useMobileDictationClearance } from '../../dictation/mobile-dictation-host-context'
import { NextStepBarBodySwap, nextStepBarFrameStylesSheet } from './next-step-bar-frame'

const ICONS: Record<MobileNextStepIcon, LucideIcon> = {
  push: ArrowUp,
  pull: ArrowDown,
  sync: ArrowDownUp,
  review: GitPullRequest,
  agent: Sparkles,
  merge: GitMerge,
  complete: Check
}

type ComposerState = Pick<
  MobileSourceControlState,
  | 'busyAction'
  | 'commitMessage'
  | 'setCommitMessage'
  | 'generatingMessage'
  | 'commitMessageAiEnabled'
  | 'stagedCount'
  | 'generateCommitMessage'
  | 'cancelGenerateCommitMessage'
>

type Props = {
  view: MobileNextStepBarView
  /** The one it all happens to. */
  branch: string | null
  composer: ComposerState
  primaryAction: MobileSourceControlPrimaryAction
  keyboardLift: number
  bottomInset: number
  /** A failed bar action, e.g. a push the remote rejected. */
  notice: string | null
  /** How the last "Fix/Resolve with" launch went, with its prompt when it wasn't delivered. */
  agentNotice: (PrAiTriageLaunchNotice & { availability: MobileAgentLaunchAvailability }) | null
  /** Set while Merge waits for the user to confirm. */
  mergeConfirm: MobileMergeConfirm | null
  /** Over a grouped page (the PR tab), so the bar takes the page's grey instead of a white band. */
  onGroupedPage?: boolean
  onHeightChange: (height: number) => void
}

/** The one next action for the branch, at the foot of both Source Control tabs. */
export function MobileSourceControlNextStepBar({
  view,
  branch,
  composer,
  primaryAction,
  keyboardLift,
  bottomInset,
  notice,
  agentNotice,
  mergeConfirm,
  onGroupedPage = false,
  onHeightChange
}: Props) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesThemedSheet)
  const frameStyles = useThemedStyles(nextStepBarFrameStylesSheet)
  const t = useMobileTranslation()
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  // Each step comes up where the last one was: Push after Commit, Merge when ready after Ready for review.
  // So does another branch's, once the agent has checked that out.
  const step = 'id' in view ? view.id : view.kind === 'composer' ? primaryAction.kind : view.kind
  const once = usePressOnce(`${branch}:${step}`)
  // The bar rides the keyboard only for its own commit box; for any other field it steps aside.
  const bodyRef = useRef<HostInstance>(null)
  const ownKeyboard = useWindowBottomKeyboardHeight(bottomInset, bodyRef)
  const lift = ownKeyboard > 0 ? ownKeyboard + KEYBOARD_COMMIT_BAR_CLEARANCE - bottomInset : 0
  const follow = useKeyboardFollow(lift)
  const reason = view.kind === 'button' ? view.reason : null
  const railStep = stepInRail(view, useNavRail())
  const empty = railStep
    ? !reason && !(agentNotice && saysAgentLaunch(agentNotice))
    : view.kind === 'hidden'
  const hidden = (empty && !notice) || (keyboardLift > 0 && lift === 0)
  const [barHeight, setBarHeight] = useState(0)
  // A dictation pill floats above this bar instead of over its buttons.
  useMobileDictationClearance(hidden ? 0 : barHeight + lift)
  // Once the bar has hidden (a commit's refresh, the first load), its next body rises in.
  const [hiddenBefore, setHiddenBefore] = useState(hidden)
  if (hidden && !hiddenBefore) {
    setHiddenBefore(true)
  }
  // A hidden bar has no layout to report, so the list would keep padding for it.
  useEffect(() => {
    if (hidden) {
      onHeightChange(0)
    }
  }, [hidden, onHeightChange])
  const bar = hidden ? null : (
    <MotionView
      ref={keepsKeyboard}
      onLayout={(event) => {
        setBarHeight(event.nativeEvent.layout.height)
        onHeightChange(event.nativeEvent.layout.height)
      }}
      style={[
        frameStyles.bar,
        onGroupedPage && frameStyles.barOnGroupedPage,
        { bottom: 0, paddingBottom: spacing.md + bottomInset },
        follow
      ]}
    >
      {agentNotice ? <AgentLaunchNotice {...agentNotice} errorStyle={styles.reasonError} /> : null}
      {notice ? (
        <Text style={[styles.reason, styles.reasonError]} numberOfLines={3}>
          {notice}
        </Text>
      ) : null}
      {/* Outside the swap, which for a moment draws the old body too. */}
      <View ref={bodyRef}>
        <NextStepBarBodySwap
          animateIn={hiddenBefore}
          swapKey={view.kind === 'button' ? `button:${view.icon}` : view.kind}
        >
          <ReadFirst style={styles.body}>
            {reason ? (
              <Text style={styles.reason} numberOfLines={2}>
                {reason.lead ? <Text style={styles.reasonLead}>{reason.lead} </Text> : null}
                {reason.text}
              </Text>
            ) : null}
            {view.kind === 'composer' ? (
              <CommitComposer
                composer={composer}
                primaryAction={{ ...primaryAction, onPress: once(primaryAction.onPress) }}
              />
            ) : railStep ? null : view.kind === 'button' ? (
              <BarButton
                key={view.id}
                label={view.label}
                Icon={ICONS[view.icon]}
                tone={view.tone}
                disabled={view.disabled}
                loading={view.loading}
                accessibilityHint={view.accessibilityHint ?? reason?.text}
                onPress={once(view.onPress)}
              />
            ) : view.kind === 'auto_merge_on' ? (
              <View style={styles.row}>
                <View style={[styles.status, styles.grow]}>
                  <GitMerge size={17} color={colors.mergeGreen} strokeWidth={2.2} />
                  <Text style={styles.labelSecondary} numberOfLines={1}>
                    {t('sourceControl.nextStep.willMergeWhenReady', 'Will merge when ready')}
                  </Text>
                </View>
                <BarButton
                  label={t('sourceControl.nextStep.cancelAutoMerge', 'Cancel')}
                  tone="secondary"
                  disabled={view.loading || view.disabled}
                  loading={view.loading}
                  accessibilityLabel={t(
                    'sourceControl.nextStep.cancelAutoMergeLabel',
                    'Cancel auto-merge'
                  )}
                  onPress={once(view.onCancel)}
                />
              </View>
            ) : view.kind === 'merged' ? (
              <View style={styles.merged}>
                <GitMerge size={16} color={colors.statusPurple} strokeWidth={2.2} />
                <Text style={styles.mergedText} numberOfLines={1}>
                  {view.baseRef
                    ? t('sourceControl.nextStep.mergedInto', 'Merged into {{base}}', {
                        base: view.baseRef
                      })
                    : t('sourceControl.nextStep.merged', 'Merged')}
                </Text>
              </View>
            ) : null}
          </ReadFirst>
        </NextStepBarBodySwap>
      </View>
      <ConfirmModal
        visible={mergeConfirm !== null}
        title={mergeConfirm?.title ?? ''}
        message={mergeConfirm?.message}
        confirmLabel={mergeConfirm?.confirmLabel ?? ''}
        onConfirm={() => mergeConfirm?.onConfirm()}
        onCancel={() => mergeConfirm?.onCancel()}
      />
    </MotionView>
  )
  return (
    <>
      {bar}
      {railStep ? (
        <RailStep key={railStep.id} step={railStep} onPress={once(railStep.onPress)} />
      ) : null}
    </>
  )
}

type ButtonView = Extract<MobileNextStepBarView, { kind: 'button' }>

/** Merge when ready asks nothing before it lets a pull request merge itself, so it stays on the page. */
function stepInRail(view: MobileNextStepBarView, inRail: boolean): ButtonView | null {
  return inRail && view.kind === 'button' && view.tone !== 'secondary' ? view : null
}

function RailStep({ step, onPress }: { step: ButtonView; onPress: () => void }) {
  return (
    <RailMainAction
      label={step.label}
      icon={ICONS[step.icon]}
      busy={step.loading}
      disabled={step.disabled}
      accessibilityHint={step.accessibilityHint ?? step.reason?.text}
      onPress={onPress}
    />
  )
}

// The sheets' bottom button, so the bar's action matches every other screen's commit.
function BarButton({
  label,
  Icon,
  tone,
  disabled,
  loading,
  accessibilityLabel,
  accessibilityHint,
  onPress
}: {
  label: string
  Icon?: LucideIcon
  tone: MobileNextStepTone
  disabled: boolean
  loading: boolean
  accessibilityLabel?: string
  accessibilityHint?: string
  onPress: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesThemedSheet)
  const sheetButtonStyles = useThemedStyles(sheetPrimaryButtonStylesSheet)
  return tone === 'secondary' ? (
    <MobilePendingButton
      label={label}
      icon={Icon ? <Icon size={17} color={colors.textPrimary} strokeWidth={2.2} /> : undefined}
      style={[sheetButtonStyles.button, styles.buttonSecondary]}
      labelStyle={styles.labelSecondary}
      spinnerColor={colors.textPrimary}
      pending={loading}
      disabled={disabled}
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
    />
  ) : (
    <SheetPrimaryButton
      label={label}
      icon={Icon}
      tone={tone === 'merge' ? 'merge' : 'default'}
      busy={loading}
      disabled={disabled}
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
    />
  )
}

function CommitComposer({
  composer,
  primaryAction
}: {
  composer: ComposerState
  primaryAction: MobileSourceControlPrimaryAction
}) {
  const sourceControlStyles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const composerInputStyles = useThemedStyles(composerInputStylesSheet)
  const t = useMobileTranslation()
  const {
    busyAction,
    commitMessage,
    setCommitMessage,
    generatingMessage,
    commitMessageAiEnabled,
    stagedCount,
    generateCommitMessage,
    cancelGenerateCommitMessage
  } = composer
  const ioBusy = busyAction !== null
  // As desktop, Generate follows the Source Control AI switch; a running generation stays cancelable.
  const shouldShowGenerateButton = (commitMessageAiEnabled && stagedCount > 0) || generatingMessage
  // Typed text blocks regeneration; the same button cancels active generation.
  const generateBlockedByMessage = !generatingMessage && commitMessage.trim().length > 0
  const generateDisabled = busyAction !== null || generateBlockedByMessage
  return (
    <MessageBox
      value={stagedCount === 0 ? '' : commitMessage}
      onChangeText={setCommitMessage}
      placeholder={t('sourceControl.content.commitMessagePlaceholder', 'Commit message')}
      editable={stagedCount > 0 && !ioBusy}
      accessibilityLabel={
        stagedCount === 0
          ? t(
              'sourceControl.content.commitMessageDisabled',
              'Commit message disabled. No staged files.'
            )
          : undefined
      }
      leading={
        shouldShowGenerateButton ? (
          <Pressable
            style={({ pressed }) => [
              composerInputStyles.controlButton,
              generateDisabled && composerInputStyles.disabled,
              pressed && composerInputStyles.pressed
            ]}
            disabled={generateDisabled}
            accessibilityRole="button"
            accessibilityState={{ disabled: generateDisabled }}
            accessibilityHint={
              generateBlockedByMessage
                ? t('sourceControl.content.regenerateHint', 'Clear the message to regenerate.')
                : undefined
            }
            onPress={() =>
              generatingMessage ? cancelGenerateCommitMessage() : void generateCommitMessage()
            }
            accessibilityLabel={
              generatingMessage
                ? t('sourceControl.content.cancelGeneration', 'Cancel commit message generation')
                : t('sourceControl.content.generateMessage', 'Generate commit message with AI')
            }
          >
            {generatingMessage ? (
              <ActivityIndicator size="small" color={colors.textSecondary} />
            ) : (
              <Sparkles size={17} color={colors.textSecondary} strokeWidth={2} />
            )}
          </Pressable>
        ) : null
      }
      trailing={
        <Pressable
          style={({ pressed }) => [
            sourceControlStyles.commitButton,
            primaryAction.disabled && sourceControlStyles.commitButtonDisabled,
            pressed && composerInputStyles.pressed
          ]}
          onPress={() => {
            // The message is done, so the keyboard leaves with the tap.
            Keyboard.dismiss()
            primaryAction.onPress()
          }}
          disabled={primaryAction.disabled}
          accessibilityRole="button"
          accessibilityLabel={primaryAction.accessibilityLabel}
          accessibilityHint={primaryAction.accessibilityHint}
        >
          {primaryAction.loading ? (
            <ActivityIndicator
              size="small"
              color={primaryAction.disabled ? colors.textPrimary : colors.onAccent}
            />
          ) : (
            <Text
              style={[
                sourceControlStyles.commitButtonText,
                primaryAction.disabled && sourceControlStyles.commitButtonDisabledText
              ]}
            >
              {primaryAction.label}
            </Text>
          )}
        </Pressable>
      }
    />
  )
}

const stylesThemedSheet = themedStyleSheet((colors) => ({
  reason: {
    color: colors.textSecondary,
    fontSize: typography.metaSize,
    textAlign: 'center'
  },
  reasonLead: { color: colors.textPrimary, fontWeight: '600' },
  reasonError: { color: colors.statusRed, fontSize: typography.metaSize, textAlign: 'center' },
  body: { gap: spacing.sm },
  row: { flexDirection: 'row', gap: spacing.sm },
  grow: { flex: 1 },
  // "Will merge when ready": a status in the button's frame, not a control.
  status: {
    minHeight: 48,
    borderRadius: radii.button,
    backgroundColor: colors.translucentFill,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg
  },
  buttonSecondary: { backgroundColor: colors.translucentFill },
  labelSecondary: { ...type.button, color: colors.textPrimary },
  merged: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.sm
  },
  mergedText: { ...type.button, fontWeight: '400', color: colors.textSecondary }
}))
