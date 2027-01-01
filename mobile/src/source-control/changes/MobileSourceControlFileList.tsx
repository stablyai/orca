import { memo, useMemo, type ReactNode } from 'react'
import { Pressable, SectionList, Text, View } from 'react-native'
import { shortRefLabel } from '../../../../src/shared/source-control/short-ref-label'
import { SectionHeader } from '../../components/list/ListGroup'
import {
  BranchFileRow,
  ChangeFileRow,
  GitFileRow,
  InertChangeFileRow,
  type FileRowState
} from './MobileSourceControlFileRows'
import type {
  MobileBranchEntryView,
  MobileGitStatusEntryView
} from './mobile-source-control-screen-state'
import type { MobileSourceControlState } from '../use-mobile-source-control-state'
import { useMobileColorScheme } from '../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { stylesSheet } from '../mobile-source-control-styles'
import { hubStylesSheet } from '../panel/mobile-source-control-hub-styles'
import { useThemedStyles } from '../../theme/themed-styles'
import { LeavingFileRow, MovingFileRow, useFileRowMoves, type FileRowMove } from './file-row-moves'
import { WaitSpinner } from '../../components/feedback/WaitSpinner'
import { SourceControlErrorText } from './SourceControlErrorText'

type FileEntry = MobileGitStatusEntryView | MobileBranchEntryView
function isWorkingTreeEntry(entry: FileEntry): entry is MobileGitStatusEntryView {
  return typeof entry.discardActionId === 'string'
}

type FileSection = {
  key: string
  title: string
  trailing?: ReactNode
  data: readonly FileEntry[]
}

const NO_ENTRIES: readonly FileEntry[] = []

function fileEntryKey(item: FileEntry): string {
  return `${isWorkingTreeEntry(item) ? item.area : 'committed'}:${item.path}:${item.oldPath ?? ''}`
}

type FileListState = FileRowState &
  Pick<
    MobileSourceControlState,
    | 'sections'
    | 'status'
    | 'shouldShowBranchCompareSection'
    | 'branchEntries'
    | 'branchCompareState'
    | 'branchCompareResult'
    | 'stageablePaths'
    | 'unstageablePaths'
    | 'stageAll'
    | 'unstageAll'
  >

export function MobileSourceControlFileList({
  state,
  header,
  bottomInset,
  stageAllInBar = false,
  animateMoves
}: {
  state: FileListState
  /** The status line, Commits row and conflict banner above the sections. */
  header: ReactNode
  /** Clears the next-step bar the panel floats over the list. */
  bottomInset: number
  stageAllInBar?: boolean
  /** Off while the list is hidden, so it does no motion work nobody sees. */
  animateMoves: boolean
}) {
  const styles = useThemedStyles(stylesSheet)
  const hubStyles = useThemedStyles(hubStylesSheet)
  const colorScheme = useMobileColorScheme()
  const t = useMobileTranslation()
  const busy = state.busyAction !== null
  const merging = state.status?.conflictOperation === 'merge'
  // A capped all-staged prefix can hide unstaged rows.
  const canStageAll = state.stageablePaths.length > 0 || state.status?.didHitLimit === true
  const sectionAction = (label: string, onPress: () => void, enabled: boolean) => (
    <Pressable
      onPress={onPress}
      disabled={busy || !enabled}
      accessibilityRole="button"
      style={({ pressed }) => [
        styles.sectionActionTarget,
        (busy || !enabled) && styles.iconButtonDisabled,
        pressed && styles.sectionActionPressed
      ]}
    >
      <Text style={styles.sectionAction}>{label}</Text>
    </Pressable>
  )
  // A capped listing can hide every unstaged file behind a staged prefix; keep Stage all reachable.
  const cappedWithoutUnstaged =
    state.status?.didHitLimit === true &&
    !state.sections.some((section) => section.id === 'unstaged')
  const stageAllOnStaged =
    cappedWithoutUnstaged && state.sections.some((section) => section.id === 'staged')
  const stageAllOnConflicts = cappedWithoutUnstaged && !stageAllOnStaged
  const stageAllAction = stageAllInBar
    ? null
    : sectionAction(
        t('sourceControl.fileList.stageAll', 'Stage all'),
        () => void state.stageAll(),
        canStageAll
      )
  const sections: FileSection[] = state.sections.map((section) => {
    const title =
      merging && section.id === 'staged'
        ? t('sourceControl.fileList.mergedCleanly', 'Merged cleanly')
        : section.title
    return {
      key: section.id,
      title: `${title} ${section.data.length}`,
      trailing:
        (section.id === 'unstaged' || (section.id === 'conflicts' && stageAllOnConflicts)) &&
        stageAllAction ? (
          <View style={styles.sectionActions}>{stageAllAction}</View>
        ) : section.id === 'staged' ? (
          <View style={styles.sectionActions}>
            {stageAllOnStaged ? stageAllAction : null}
            {merging
              ? null
              : sectionAction(
                  t('sourceControl.fileList.unstageAll', 'Unstage all'),
                  () => void state.unstageAll(),
                  state.unstageablePaths.length > 0
                )}
          </View>
        ) : undefined,
      data: section.data
    }
  })
  const compare = state.branchCompareResult
  if (state.shouldShowBranchCompareSection) {
    const ready = state.branchCompareState.kind === 'ready' && compare?.summary.status === 'ready'
    const onThisBranch = t('sourceControl.fileList.onThisBranchHeading', 'On this branch')
    sections.push({
      key: 'committed',
      title: ready ? `${onThisBranch} ${state.branchEntries.length}` : onThisBranch,
      trailing: compare?.summary.baseRef ? (
        <Text style={styles.sectionMeta}>
          {t('sourceControl.fileList.versusBase', 'vs {{base}}', {
            base: shortRefLabel(compare.summary.baseRef).replace(/^origin\//, '')
          })}
        </Text>
      ) : undefined,
      data: ready ? state.branchEntries : NO_ENTRIES
    })
  }
  const {
    busyAction,
    moveFiles,
    openDiffForFile,
    readDiffAhead,
    resolveConflict,
    setDiscardTarget,
    stagingFailure
  } = state
  const rowState = useMemo(
    (): FileRowState => ({
      busyAction,
      moveFiles,
      openDiffForFile,
      readDiffAhead,
      resolveConflict,
      setDiscardTarget,
      stagingFailure
    }),
    [
      busyAction,
      moveFiles,
      openDiffForFile,
      readDiffAhead,
      resolveConflict,
      setDiscardTarget,
      stagingFailure
    ]
  )
  const movingSections = useFileRowMoves(sections, fileEntryKey, animateMoves)
  return (
    <SectionList<FileRowMove<FileEntry>, (typeof movingSections)[number]>
      style={hubStyles.tabBody}
      sections={movingSections}
      extraData={colorScheme}
      ListHeaderComponent={<>{header}</>}
      renderItem={({ item: { item, leaving, arriving } }) => (
        <FileListRow item={item} leaving={leaving} arriving={arriving} state={rowState} />
      )}
      keyExtractor={(move) => move.key}
      renderSectionHeader={({ section }) => {
        const heading = (
          <View style={styles.sectionHeaderBleed}>
            <SectionHeader title={section.title} trailing={section.trailing} />
          </View>
        )
        return section.leaving ? (
          <LeavingFileRow>{heading}</LeavingFileRow>
        ) : (
          <MovingFileRow arriving={section.arriving}>
            {heading}
            {section.key === 'committed' ? <BranchCompareState state={state} /> : null}
          </MovingFileRow>
        )
      }}
      stickySectionHeadersEnabled={false}
      contentContainerStyle={[styles.listContent, { paddingBottom: bottomInset }]}
    />
  )
}

// Memoized: each tap redraws the list, which can hold hundreds of rows.
const FileListRow = memo(function FileListRow({
  item,
  leaving,
  arriving,
  state
}: Pick<FileRowMove<FileEntry>, 'item' | 'leaving' | 'arriving'> & { state: FileRowState }) {
  if (leaving) {
    // The fading copy has no controls, so a quick second tap where they were does nothing.
    return (
      <LeavingFileRow>
        {isWorkingTreeEntry(item) ? (
          <InertChangeFileRow item={item} />
        ) : (
          <GitFileRow
            status={item.status}
            path={item.path}
            oldPath={item.oldPath}
            added={item.added}
            removed={item.removed}
            disabled
            accessibilityLabel={item.path}
          />
        )}
      </LeavingFileRow>
    )
  }
  return (
    <MovingFileRow arriving={arriving}>
      {isWorkingTreeEntry(item) ? (
        <ChangeFileRow item={item} state={state} />
      ) : (
        <BranchFileRow entry={item} state={state} />
      )}
    </MovingFileRow>
  )
})

// Loading or failure under "On this branch", where its rows would be.
function BranchCompareState({ state }: { state: FileListState }) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { branchCompareState, branchCompareResult } = state
  const message =
    branchCompareState.kind === 'error'
      ? branchCompareState.message
      : branchCompareResult && branchCompareResult.summary.status !== 'ready'
        ? (branchCompareResult.summary.errorMessage ??
          t('sourceControl.fileRows.committedUnavailable', 'Committed changes unavailable.'))
        : null
  if (branchCompareState.kind === 'loading') {
    return (
      <WaitSpinner style={styles.branchStateRow}>
        <Text style={[styles.branchStateWords, styles.branchStateText]}>
          {message ?? t('sourceControl.fileRows.loadingCommitted', 'Loading committed changes...')}
        </Text>
      </WaitSpinner>
    )
  }
  return message === null ? null : (
    <View style={styles.branchStateRow}>
      <View style={styles.branchStateWords}>
        <SourceControlErrorText
          error={message}
          failed={t(
            'sourceControl.fileRows.committedUnavailable',
            'Committed changes unavailable.'
          )}
          style={styles.branchStateText}
        />
      </View>
    </View>
  )
}
