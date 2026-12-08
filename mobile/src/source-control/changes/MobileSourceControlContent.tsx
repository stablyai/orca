import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { hostUpdateRefusal } from '../../host-update-notice/host-update-refusals'
import { Animated, Easing } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useReducedMotionEnabled } from '../../platform/accessibility/use-reduced-motion'
import { SHEET_CURVE } from '../../components/motion/sheet-motion-values'
import { CircleCheck } from 'lucide-react-native'
import { ScrollView, View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { EmptyState } from '../../ui/components/EmptyState'
import { Spinner } from '../../ui/components/Progress'
import { MobileSourceControlChangesHeader } from './MobileSourceControlChangesHeader'
import { MobileCommitFailurePanel } from '../commits/MobileCommitFailurePanel'
import { MobileSourceControlFileList } from './MobileSourceControlFileList'
import type { MobileSourceControlState } from '../use-mobile-source-control-state'

const CLEAN_FADE_MS = 240
const REDUCED_CLEAN_FADE_MS = 150
// Room under the last row, above the next-step bar.
const LIST_END_SPACE = 16

// The clean state settles in when a commit empties the list; on load it is simply there.
function CleanStateFade({ animate, children }: { animate: boolean; children: ReactNode }) {
  const reducedMotion = useReducedMotionEnabled() === true
  const shown = useRef(new Animated.Value(animate ? 0 : 1)).current
  useEffect(() => {
    if (!animate) {
      return
    }
    Animated.timing(shown, {
      toValue: 1,
      duration: reducedMotion ? REDUCED_CLEAN_FADE_MS : CLEAN_FADE_MS,
      easing: Easing.bezier(...SHEET_CURVE),
      useNativeDriver: true
    }).start()
  }, [animate, reducedMotion, shown])
  const scale = reducedMotion
    ? 1
    : shown.interpolate({ inputRange: [0, 1], outputRange: [0.97, 1] })
  return (
    <Animated.View style={{ flex: 1, opacity: shown, transform: [{ scale }] }}>
      {children}
    </Animated.View>
  )
}

type Props = {
  state: Omit<MobileSourceControlState, 'primaryActionArgs'>
  stageAllInBar: boolean
  /** False while the PR tab covers it; a hidden list skips row motion. */
  visible: boolean
  /** Clears the next-step bar the panel floats over the list. */
  bottomInset: number
  onOpenCommits: () => void
}

export function MobileSourceControlContent({
  state,
  stageAllInBar,
  visible,
  bottomInset,
  onOpenCommits
}: Props) {
  const t = useMobileTranslation()
  const { busyAction, hasVisibleChanges } = state
  // Commit runners keep busyAction set ('commit…') until the refreshed status has landed.
  const [listShown, setListShown] = useState(hasVisibleChanges)
  const [cleanedByCommit, setCleanedByCommit] = useState(false)
  if (listShown !== hasVisibleChanges) {
    setListShown(hasVisibleChanges)
    setCleanedByCommit(!hasVisibleChanges && busyAction?.startsWith('commit') === true)
  }
  // Pick only what the list reads, so commit-message keystrokes never re-render its rows.
  const {
    connState,
    status,
    branchLabel,
    branchCompareResult,
    actionError,
    commitFailureRecovery,
    commitFailureRecoveryAction,
    openBranchPicker,
    sections,
    shouldShowBranchCompareSection,
    branchEntries,
    branchCompareState,
    stageablePaths,
    unstageablePaths,
    stageAll,
    unstageAll,
    openDiffForFile,
    resolveConflict,
    runGitAction,
    setDiscardTarget
  } = state
  const header = useMemo(
    () => (
      <MobileSourceControlChangesHeader
        state={{
          status,
          branchLabel,
          branchCompareResult,
          busyAction,
          openBranchPicker
        }}
        onOpenCommits={onOpenCommits}
      />
    ),
    [branchCompareResult, branchLabel, busyAction, onOpenCommits, openBranchPicker, status]
  )
  const list = useMemo(
    () => (
      <MobileSourceControlFileList
        state={{
          sections,
          status,
          shouldShowBranchCompareSection,
          branchEntries,
          branchCompareState,
          branchCompareResult,
          stageablePaths,
          unstageablePaths,
          stageAll,
          unstageAll,
          busyAction,
          openDiffForFile,
          resolveConflict,
          runGitAction,
          setDiscardTarget
        }}
        header={header}
        bottomInset={bottomInset + LIST_END_SPACE}
        stageAllInBar={stageAllInBar}
        animateMoves={visible}
      />
    ),
    [
      visible,
      bottomInset,
      branchCompareResult,
      branchCompareState,
      branchEntries,
      busyAction,
      header,
      openDiffForFile,
      stageAllInBar,
      resolveConflict,
      runGitAction,
      sections,
      setDiscardTarget,
      shouldShowBranchCompareSection,
      stageAll,
      stageablePaths,
      status,
      unstageAll,
      unstageablePaths
    ]
  )
  // Outside the list, so a failure stays in view however far the rows are scrolled.
  const feedback =
    connState !== 'connected' || commitFailureRecovery || actionError ? (
      <View className="pt-1">
        {connState !== 'connected' ? (
          // Retained rows look actionable offline; say so in one quiet line above them.
          <View className="flex-row items-center gap-2 px-4 pt-2">
            <Spinner />
            <Text variant="footnote" tone="muted" className="shrink">
              {t('sourceControl.content.reconnectingToComputer', 'Reconnecting…')}
            </Text>
          </View>
        ) : null}
        {commitFailureRecovery ? (
          <View className="px-4">
            <MobileCommitFailurePanel
              failure={commitFailureRecovery}
              action={commitFailureRecoveryAction}
            />
          </View>
        ) : hostUpdateRefusal(actionError) === 'stage-all' ? (
          <HostUpdateNotice
            variant="row"
            feature={t(
              'sourceControl.content.stageAllNeedsNewerOrca',
              'Staging all changes needs a newer version. Nothing was staged.'
            )}
          />
        ) : actionError ? (
          // Whole but bounded: a git error's useful part ("hint: …") is usually its last lines.
          <ScrollView className="max-h-29 grow-0 px-4" nestedScrollEnabled>
            <Text variant="footnote" tone="danger" className="pt-2" selectable>
              {actionError}
            </Text>
          </ScrollView>
        ) : null}
      </View>
    ) : null
  if (!hasVisibleChanges) {
    return (
      <View className="flex-1">
        {feedback}
        <View className="pt-1">{header}</View>
        <CleanStateFade animate={cleanedByCommit}>
          <View className="flex-1" style={{ paddingBottom: bottomInset }}>
            <EmptyState
              icon={CircleCheck}
              title={t('sourceControl.content.noChanges', 'No changes')}
            />
          </View>
        </CleanStateFade>
      </View>
    )
  }
  return (
    <View className="flex-1">
      {feedback}
      {list}
    </View>
  )
}
