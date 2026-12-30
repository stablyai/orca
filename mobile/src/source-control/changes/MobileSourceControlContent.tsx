import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ListGroup } from '../../components/list/ListGroup'
import { HostUpdateNotice } from '../../host-update-notice/HostUpdateNotice'
import { hostUpdateRefusal } from '../../host-update-notice/host-update-refusals'
import { ActivityIndicator, Animated, Easing, ScrollView, Text, View } from 'react-native'
import { spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { Presence } from '../../components/motion/AutoHeight'
import { SHEET_CURVE } from '../../components/motion/sheet-motion-values'
import { CircleCheck } from 'lucide-react-native'
import { MobileLoadErrorState, MobileStateView } from '../../components/feedback/MobileStateView'
import { MobileSourceControlChangesHeader } from './MobileSourceControlChangesHeader'
import { MobileCommitFailurePanel } from '../commits/MobileCommitFailurePanel'
import { MobileSourceControlFileList } from './MobileSourceControlFileList'
import { SourceControlErrorText } from './SourceControlErrorText'
import { mobileStatusReadError } from './mobile-status-read-error'
import type { MobileSourceControlState } from '../use-mobile-source-control-state'
import { stylesSheet } from '../mobile-source-control-styles'
import { hubStylesSheet } from '../panel/mobile-source-control-hub-styles'
import { useThemedStyles } from '../../theme/themed-styles'

const CLEAN_FADE_MS = 240
const REDUCED_CLEAN_FADE_MS = 150

// The clean state settles in when a commit empties the list; on load it is simply there.
function CleanStateFade({ animate, children }: { animate: boolean; children: ReactNode }) {
  const styles = useThemedStyles(hubStylesSheet)
  const reducedMotion = useReduceMotion()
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
    <Animated.View style={[styles.tabBody, { opacity: shown, transform: [{ scale }] }]}>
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
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const hubStyles = useThemedStyles(hubStylesSheet)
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
    commitCount,
    actionError,
    actionErrorLead,
    dismissActionError,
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
    moveFiles,
    stagingFailure,
    setDiscardTarget,
    loadStatus
  } = state
  const readError = mobileStatusReadError(status)
  const feedbackError = actionError || (hasVisibleChanges ? readError : undefined)
  const header = useMemo(
    () => (
      <MobileSourceControlChangesHeader
        state={{
          status,
          branchLabel,
          commitCount,
          busyAction,
          openBranchPicker
        }}
        onOpenCommits={onOpenCommits}
      />
    ),
    [branchLabel, busyAction, commitCount, onOpenCommits, openBranchPicker, status]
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
          moveFiles,
          stagingFailure,
          setDiscardTarget
        }}
        header={header}
        bottomInset={bottomInset + spacing.lg}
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
      moveFiles,
      stagingFailure,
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
    connState !== 'connected' || commitFailureRecovery || feedbackError ? (
      <View style={hubStyles.changesControls}>
        {connState !== 'connected' ? (
          // Retained rows look actionable offline; say so in one quiet line above them.
          <View style={styles.feedbackLine}>
            <ActivityIndicator size="small" color={colors.textSecondary} />
            <Text style={styles.feedbackText}>
              {t('sourceControl.content.reconnectingToComputer', 'Reconnecting…')}
            </Text>
          </View>
        ) : null}
        {commitFailureRecovery ? (
          <MobileCommitFailurePanel
            failure={commitFailureRecovery}
            action={commitFailureRecoveryAction}
          />
        ) : hostUpdateRefusal(actionError) === 'stage-all' ? (
          <ListGroup>
            <HostUpdateNotice
              variant="row"
              feature={t(
                'sourceControl.content.stageAllNeedsNewerOrca',
                'Staging all changes needs a newer version. Nothing was staged.'
              )}
            />
          </ListGroup>
        ) : feedbackError ? (
          // Bounded, so a long hook log scrolls here instead of pushing the files away.
          <ScrollView style={styles.feedbackScroll} nestedScrollEnabled>
            <SourceControlErrorText
              error={feedbackError}
              lead={actionErrorLead}
              onClose={actionError ? dismissActionError : undefined}
              style={[styles.feedbackText, styles.feedbackError]}
            />
          </ScrollView>
        ) : null}
      </View>
    ) : null
  // A failed read lists nothing without proving the tree clean.
  if (!hasVisibleChanges && readError !== undefined) {
    return (
      <View style={hubStyles.tabBody}>
        <Presence>{feedback}</Presence>
        {status?.branch || status?.head ? (
          <View style={hubStyles.changesControls}>{header}</View>
        ) : null}
        <MobileLoadErrorState
          error={readError}
          onRetry={() => void loadStatus({ force: true })}
          bottomInset={bottomInset}
        />
      </View>
    )
  }
  if (!hasVisibleChanges) {
    return (
      <View style={hubStyles.tabBody}>
        <Presence>{feedback}</Presence>
        {state.folderProject ? null : <View style={hubStyles.changesControls}>{header}</View>}
        <CleanStateFade animate={cleanedByCommit}>
          <MobileStateView
            icon={CircleCheck}
            title={t('sourceControl.content.noChanges', 'No changes')}
            bottomInset={bottomInset}
          />
        </CleanStateFade>
      </View>
    )
  }
  return (
    <View style={hubStyles.tabBody}>
      <Presence>{feedback}</Presence>
      {list}
    </View>
  )
}
