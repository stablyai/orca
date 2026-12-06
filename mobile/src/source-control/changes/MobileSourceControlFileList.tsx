import type { ReactNode } from 'react'
import { SectionList, StyleSheet } from 'react-native'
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
import { View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { Button } from '../../ui/components/Button'
import { Spinner } from '../../ui/components/Progress'
import { SourceControlSectionHeader } from './SourceControlSectionHeader'
import { LeavingFileRow, MovingFileRow, useFileRowMoves, type FileRowMove } from './file-row-moves'

type FileEntry = MobileGitStatusEntryView | MobileBranchEntryView
function isWorkingTreeEntry(entry: FileEntry): entry is MobileGitStatusEntryView {
  return typeof entry.stageActionId === 'string'
}

type FileSection = {
  key: string
  title: string
  trailing?: ReactNode | string
  data: readonly FileEntry[]
}

const NO_ENTRIES: readonly FileEntry[] = []

function fileEntryKey(item: FileEntry): string {
  return `${isWorkingTreeEntry(item) ? item.area : 'committed'}:${item.path}:${item.oldPath ?? ''}`
}

export type FileListState = FileRowState &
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
  const colorScheme = useMobileColorScheme()
  const t = useMobileTranslation()
  const busy = state.busyAction !== null
  const merging = state.status?.conflictOperation === 'merge'
  // A capped all-staged prefix can hide unstaged rows.
  const canStageAll = state.stageablePaths.length > 0 || state.status?.didHitLimit === true
  const sectionAction = (label: string, onPress: () => void, enabled: boolean) => (
    <Button
      label={label}
      onPress={onPress}
      disabled={busy || !enabled}
      variant="tertiary"
      size="sm"
    />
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
          stageAllAction
        ) : section.id === 'staged' ? (
          <>
            {stageAllOnStaged ? stageAllAction : null}
            {merging
              ? null
              : sectionAction(
                  t('sourceControl.fileList.unstageAll', 'Unstage all'),
                  () => void state.unstageAll(),
                  state.unstageablePaths.length > 0
                )}
          </>
        ) : undefined,
      data: section.data
    }
  })
  const compare = state.branchCompareResult
  if (state.shouldShowBranchCompareSection) {
    const ready = state.branchCompareState.kind === 'ready' && compare?.summary.status === 'ready'
    sections.push({
      key: 'committed',
      title: t('sourceControl.fileList.onThisBranch', 'On this branch {{count}}', {
        count: state.branchEntries.length
      }),
      trailing: compare?.summary.baseRef
        ? t('sourceControl.fileList.versusBase', 'vs {{base}}', {
            base: compare.summary.baseRef.replace(/^origin\//, '')
          })
        : undefined,
      data: ready ? state.branchEntries : NO_ENTRIES
    })
  }
  const movingSections = useFileRowMoves(sections, fileEntryKey, animateMoves)
  return (
    <SectionList<FileRowMove<FileEntry>, FileSection & { data: FileRowMove<FileEntry>[] }>
      sections={movingSections}
      extraData={colorScheme}
      ListHeaderComponent={<>{header}</>}
      renderItem={({ item: { item, leaving, arriving }, index, section }) => {
        // Paper draws no hairline under a group's last row.
        const separator = index < section.data.length - 1
        if (leaving) {
          // The fading copy has no controls, so a quick second tap where they were does nothing.
          return (
            <LeavingFileRow>
              {isWorkingTreeEntry(item) ? (
                <InertChangeFileRow item={item} separator={separator} />
              ) : (
                <GitFileRow
                  status={item.status}
                  path={item.path}
                  oldPath={item.oldPath}
                  added={item.added}
                  removed={item.removed}
                  disabled
                  separator={separator}
                  accessibilityLabel={item.path}
                />
              )}
            </LeavingFileRow>
          )
        }
        const row = isWorkingTreeEntry(item) ? (
          <ChangeFileRow item={item} state={state} separator={separator} />
        ) : (
          <BranchFileRow entry={item} state={state} separator={separator} />
        )
        return <MovingFileRow arriving={arriving}>{row}</MovingFileRow>
      }}
      keyExtractor={(move) => move.key}
      renderSectionHeader={({ section }) => (
        <View>
          <SourceControlSectionHeader title={section.title} trailing={section.trailing} />
          {section.key === 'committed' ? <BranchCompareState state={state} /> : null}
        </View>
      )}
      stickySectionHeadersEnabled={false}
      contentContainerStyle={{ paddingBottom: bottomInset }}
    />
  )
}

// Loading or failure under "On this branch", where its rows would be.
function BranchCompareState({ state }: { state: FileListState }) {
  const t = useMobileTranslation()
  const { branchCompareState, branchCompareResult } = state
  const message =
    branchCompareState.kind === 'error'
      ? branchCompareState.message
      : branchCompareResult && branchCompareResult.summary.status !== 'ready'
        ? (branchCompareResult.summary.errorMessage ??
          t('sourceControl.fileRows.committedUnavailable', 'Committed changes unavailable.'))
        : null
  if (branchCompareState.kind !== 'loading' && message === null) {
    return null
  }
  return (
    <View className="min-h-11 flex-row items-center gap-2 px-4 py-3">
      {branchCompareState.kind === 'loading' ? <Spinner /> : null}
      <Text variant="footnote" tone="muted" className="flex-1">
        {message ?? t('sourceControl.fileRows.loadingCommitted', 'Loading committed changes...')}
      </Text>
      <View
        pointerEvents="none"
        className="absolute right-0 bottom-0 left-4 bg-separator"
        style={{ height: StyleSheet.hairlineWidth }}
      />
    </View>
  )
}
