import { useEffect, useState } from 'react'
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
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { KEYBOARD_COMMIT_BAR_CLEARANCE } from '../changes/mobile-source-control-screen-state'
import type { MobileSourceControlState } from '../use-mobile-source-control-state'
import type { MobileSourceControlPrimaryAction } from '../workflows/mobile-source-control-primary-action'
import { AgentLaunchNotice } from '../../agents/presentation/AgentLaunchNotice'
import type { MobileMergeConfirm } from './use-mobile-source-control-next-step'
import type { MobileAgentLaunchAvailability } from '../../session/agent-launch/mobile-agent-launch-availability'
import type { PrAiTriageLaunchNotice } from '../review/agent-launch/use-mobile-pr-ai-triage'
import type {
  MobileNextStepBarView,
  MobileNextStepIcon,
  MobileNextStepTone
} from './mobile-source-control-next-step'
import { useMobileDictationClearance } from '../../dictation/mobile-dictation-host-context'
import { NextStepBarBodySwap, NextStepBarFrame } from './next-step-bar-frame'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { Button } from '../../ui/components/Button'
import { Dialog } from '../../ui/components/Dialog'
import { Spinner } from '../../ui/components/Progress'
import { Icon } from '../../ui/icon'
import { pressFillStyle } from '../../ui/press'
import { textStyles } from '../../ui/theme/tokens'
import { useUiColors } from '../../ui/theme/use-ui-colors'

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
  const colors = useUiColors()
  const t = useMobileTranslation()
  const [composerFocused, setComposerFocused] = useState(false)
  // The bar rides the keyboard only for its own commit box; for any other field it steps aside.
  const lift = composerFocused && view.kind === 'composer' ? keyboardLift : 0
  const hidden = (view.kind === 'hidden' && !notice) || (keyboardLift > 0 && lift === 0)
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
  if (hidden) {
    return null
  }
  const reason = view.kind === 'button' ? view.reason : null
  return (
    <NextStepBarFrame
      grouped={onGroupedPage}
      bottom={lift > 0 ? lift + KEYBOARD_COMMIT_BAR_CLEARANCE : 0}
      bottomInset={lift > 0 ? 0 : bottomInset}
      onHeightChange={(height) => {
        setBarHeight(height)
        onHeightChange(height)
      }}
    >
      {agentNotice ? (
        <AgentLaunchNotice
          {...agentNotice}
          // AgentLaunchNotice takes a text style: footnote in danger-text, centred.
          errorStyle={{ ...textStyles.footnote, color: colors.dangerText, textAlign: 'center' }}
        />
      ) : null}
      {notice ? (
        <Text variant="footnote" tone="danger" className="text-center" numberOfLines={3}>
          {notice}
        </Text>
      ) : null}
      <NextStepBarBodySwap
        animateIn={hiddenBefore}
        swapKey={view.kind === 'button' ? `button:${view.icon}` : view.kind}
      >
        <View className="gap-2">
          {reason ? (
            <Text variant="footnote" tone="muted" className="text-center" numberOfLines={2}>
              {reason.lead ? (
                <Text variant="footnote" weight="semibold">
                  {reason.lead}{' '}
                </Text>
              ) : null}
              {reason.text}
            </Text>
          ) : null}
          {view.kind === 'composer' ? (
            <CommitComposer
              composer={composer}
              primaryAction={primaryAction}
              onFocusChange={setComposerFocused}
            />
          ) : view.kind === 'button' ? (
            <BarButton
              label={view.label}
              icon={ICONS[view.icon]}
              tone={view.tone}
              disabled={view.disabled}
              loading={view.loading}
              accessibilityHint={view.accessibilityHint ?? reason?.text}
              onPress={view.onPress}
            />
          ) : view.kind === 'auto_merge_on' ? (
            <View className="flex-row gap-2">
              {/* A status in the button's frame, not a control: icon + grey text. */}
              <View className="h-13 flex-1 flex-row items-center justify-center gap-1.5">
                <Icon icon={GitMerge} size={16} color={colors.successText} />
                <Text variant="subhead" tone="muted" numberOfLines={1}>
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
                onPress={view.onCancel}
              />
            </View>
          ) : view.kind === 'merged' ? (
            <View className="h-13 flex-row items-center justify-center gap-1.5">
              <Icon icon={GitMerge} size={16} color={colors.successText} />
              <Text variant="subhead" tone="muted" numberOfLines={1}>
                {view.baseRef
                  ? t('sourceControl.nextStep.mergedInto', 'Merged into {{base}}', {
                      base: view.baseRef
                    })
                  : t('sourceControl.nextStep.merged', 'Merged')}
              </Text>
            </View>
          ) : null}
        </View>
      </NextStepBarBodySwap>
      <Dialog
        visible={mergeConfirm !== null}
        title={mergeConfirm?.title ?? ''}
        message={mergeConfirm?.message}
        cancelLabel={t('common.cancel', 'Cancel')}
        confirmLabel={mergeConfirm?.confirmLabel ?? ''}
        onConfirm={() => mergeConfirm?.onConfirm()}
        onClose={() => mergeConfirm?.onCancel()}
      />
    </NextStepBarFrame>
  )
}

// The bar's one action: Paper's full-width lg button. Merge is the primary like any next step.
function BarButton({
  label,
  icon,
  tone,
  disabled,
  loading,
  accessibilityLabel,
  accessibilityHint,
  onPress
}: {
  label: string
  icon?: LucideIcon
  tone: MobileNextStepTone
  disabled: boolean
  loading: boolean
  accessibilityLabel?: string
  accessibilityHint?: string
  onPress: () => void
}) {
  return (
    <Button
      label={label}
      icon={icon}
      size="lg"
      variant={tone === 'secondary' ? 'secondary' : 'primary'}
      loading={loading}
      disabled={disabled}
      onPress={onPress}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
    />
  )
}

function CommitComposer({
  composer,
  primaryAction,
  onFocusChange
}: {
  composer: ComposerState
  primaryAction: MobileSourceControlPrimaryAction
  onFocusChange: (focused: boolean) => void
}) {
  const colors = useUiColors()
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
  // Unmounting a focused field sends no blur, so let go of focus on the way out.
  useEffect(() => () => onFocusChange(false), [onFocusChange])
  // As desktop, Generate follows the Source Control AI switch; a running generation stays cancelable.
  const shouldShowGenerateButton = (commitMessageAiEnabled && stagedCount > 0) || generatingMessage
  // Typed text blocks regeneration; the same button cancels active generation.
  const generateBlockedByMessage = !generatingMessage && commitMessage.trim().length > 0
  const generateDisabled = busyAction !== null || generateBlockedByMessage
  return (
    <MessageBox
      value={stagedCount === 0 ? '' : commitMessage}
      onChangeText={setCommitMessage}
      onFocus={() => onFocusChange(true)}
      onBlur={() => onFocusChange(false)}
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
          // IconButton's tonal look; it also holds the spinner while a message generates.
          <Pressable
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
            {({ pressed }) => (
              <MotionSurface
                className="size-11 items-center justify-center rounded-full"
                style={pressFillStyle(pressed, colors.fillPressed, colors.fill)}
              >
                {generatingMessage ? (
                  <Spinner />
                ) : (
                  <Icon
                    icon={Sparkles}
                    size={24}
                    color={generateDisabled ? colors.faintForeground : colors.foreground}
                  />
                )}
              </MotionSurface>
            )}
          </Pressable>
        ) : null
      }
      trailing={
        <Button
          label={primaryAction.label}
          onPress={primaryAction.onPress}
          disabled={primaryAction.disabled}
          loading={primaryAction.loading}
          accessibilityLabel={primaryAction.accessibilityLabel}
          accessibilityHint={primaryAction.accessibilityHint}
        />
      }
    />
  )
}
