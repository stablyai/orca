import type { ReactNode } from 'react'
import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import { ReadFirst } from '../../components/bottom-drawer/ReadFirst'
import { SwipeRowActions } from '../../components/list/SwipeRowActions'
import { PressWash } from '../../components/list/PressWash'
import { CircleAlert, Minus, Plus, Undo2 } from 'lucide-react-native'
import { STATUS_LABELS } from '#shared/git/status/git-status-labels'
import type { GitConflictKind, GitFileStatus } from '#shared/git/status/git-status-types'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileDiffLineStats } from '../review/diff-screen/MobileDiffReviewFileSummary'
import type {
  MobileBranchEntryView,
  MobileGitStatusEntryView
} from './mobile-source-control-screen-state'
import type { MobileSourceControlState } from '../use-mobile-source-control-state'
import { stylesSheet } from '../mobile-source-control-styles'
import { mobileConflictResolutionLabel } from '../conflicts/mobile-source-control-conflict-actions'
import { statusColor } from './mobile-git-status'
import { moveFailedText } from './staging-queue'
import { useThemedStyles } from '../../theme/themed-styles'
import { MiddleCutFileName } from '../../components/text/MiddleCutFileName'

export type FileRowState = Pick<
  MobileSourceControlState,
  | 'busyAction'
  | 'openDiffForFile'
  | 'readDiffAhead'
  | 'resolveConflict'
  | 'moveFiles'
  | 'setDiscardTarget'
  | 'stagingFailure'
>

function conflictKindLabel(kind: GitConflictKind | undefined, t: Translate): string {
  switch (kind) {
    case 'both_modified':
      return t('sourceControl.fileRows.bothModified', 'Both modified')
    case 'both_added':
      return t('sourceControl.fileRows.bothAdded', 'Both added')
    case 'deleted_by_us':
      return t('sourceControl.fileRows.deletedByUs', 'Deleted by us')
    case 'deleted_by_them':
      return t('sourceControl.fileRows.deletedByThem', 'Deleted by them')
    case 'added_by_us':
      return t('sourceControl.fileRows.addedByUs', 'Added by us')
    case 'added_by_them':
      return t('sourceControl.fileRows.addedByThem', 'Added by them')
    case 'both_deleted':
      return t('sourceControl.fileRows.bothDeleted', 'Both deleted')
    default:
      return t('sourceControl.fileRows.unresolvedConflict', 'Unresolved conflict')
  }
}

// Git paths always use '/'; the name leads so it never truncates behind its folder.
function splitGitPath(path: string): { name: string; folder: string } {
  const slash = path.lastIndexOf('/')
  return slash === -1
    ? { name: path, folder: '' }
    : { name: path.slice(slash + 1), folder: path.slice(0, slash) }
}

/** Status letter, file name over its folder, then the row's stats and action. */
function FileRowBody({
  status,
  path,
  detail,
  added,
  removed,
  trailing,
  actions
}: {
  status: GitFileStatus
  path: string
  /** Leads the folder line, e.g. a conflict kind or a rename source. */
  detail?: string
  added?: number
  removed?: number
  trailing?: ReactNode
  /** Wrapping buttons under the name, e.g. a conflict's resolutions, so the name keeps its width. */
  actions?: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const { name, folder } = splitGitPath(path)
  const subtitle = detail ? (folder ? `${detail} · ${folder}` : detail) : folder
  return (
    <>
      <View style={styles.statusBadge}>
        <Text style={[styles.statusBadgeText, { color: statusColor(status, colors) }]}>
          {STATUS_LABELS[status]}
        </Text>
      </View>
      <View style={styles.fileTextBlock}>
        <MiddleCutFileName
          name={name}
          style={[styles.fileName, status === 'deleted' && styles.fileNameGone]}
        />
        {subtitle ? (
          <Text style={styles.fileMeta} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
        {actions ? (
          <ReadFirst alike style={styles.conflictActions}>
            {actions}
          </ReadFirst>
        ) : null}
      </View>
      <MobileDiffLineStats added={added} removed={removed} />
      {trailing}
      <View pointerEvents="none" style={styles.fileRowSeparator} />
    </>
  )
}

function changeRowDetail(item: MobileGitStatusEntryView, t: Translate): string | undefined {
  return item.oldPath
    ? t('sourceControl.fileRows.renamedFrom', 'from {{path}}', { path: item.oldPath })
    : item.conflictStatus === 'unresolved'
      ? conflictKindLabel(item.conflictKind, t)
      : undefined
}

/**
 * A drawing of a working-tree row with no controls at all: the fading copy of a row that has just
 * moved, so a quick second tap where its button was can't stage, discard or resolve again.
 */
export function InertChangeFileRow({ item }: { item: MobileGitStatusEntryView }) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const detail = changeRowDetail(item, t)
  return (
    <View
      style={[styles.fileRow, (detail || splitGitPath(item.path).folder) && styles.fileRowTwoLine]}
    >
      <FileRowBody
        status={item.status}
        path={item.path}
        detail={detail}
        added={item.added}
        removed={item.removed}
        trailing={
          item.canUnstage || item.canStage ? (
            <View style={styles.iconButton}>
              {item.canUnstage ? (
                <Minus size={18} color={colors.textSecondary} strokeWidth={2.2} />
              ) : (
                <Plus size={18} color={colors.textSecondary} strokeWidth={2.2} />
              )}
            </View>
          ) : null
        }
      />
    </View>
  )
}

export function ChangeFileRow({
  item,
  state
}: {
  item: MobileGitStatusEntryView
  state: FileRowState
}) {
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const { busyAction, resolveConflict, moveFiles, setDiscardTarget } = state
  const file =
    item.area === undefined
      ? null
      : { kind: 'changes' as const, filePath: item.path, area: item.area }
  const rowBusy = busyAction === item.discardActionId || busyAction === item.resolveActionId
  const ioBusy = busyAction !== null
  const hasConflictActions = item.conflictResolutions.length > 0
  const detail = changeRowDetail(item, t)
  const refused = state.stagingFailure?.files.get(item.path)
  // Only while the row is on the side it was to leave.
  const moveError =
    refused && (refused === 'staged' ? item.canStage : item.canUnstage)
      ? moveFailedText(refused, item.path, t)
      : undefined
  // Every press in the row goes through the swipe's guard, so a drag never also presses a button.
  const conflictActions = (guard: (onPress: () => void) => () => void) =>
    !rowBusy && hasConflictActions
      ? item.conflictResolutions.map((resolution) => (
          <Pressable
            key={resolution}
            style={({ pressed }) => [
              styles.conflictActionButton,
              ioBusy && styles.iconButtonDisabled,
              pressed && styles.iconButtonPressed
            ]}
            disabled={ioBusy}
            onPress={guard(() => void resolveConflict(item, resolution))}
            hitSlop={4}
            accessibilityRole="button"
            accessibilityLabel={t(
              'sourceControl.conflictActions.resolveFile',
              '{{action}}: {{path}}',
              {
                action: mobileConflictResolutionLabel(resolution, t),
                path: item.path
              }
            )}
          >
            <Text style={styles.conflictActionText}>
              {mobileConflictResolutionLabel(resolution, t)}
            </Text>
          </Pressable>
        ))
      : null
  const trailing = (guard: (onPress: () => void) => () => void) =>
    rowBusy ? (
      // In the button's box, so the row keeps its height while the action runs.
      <View style={styles.iconButton}>
        <ActivityIndicator size="small" color={colors.textSecondary} />
      </View>
    ) : !hasConflictActions && (item.canUnstage || item.canStage) ? (
      <Pressable
        style={[styles.moveTarget, ioBusy && styles.iconButtonDisabled]}
        disabled={ioBusy}
        onPress={guard(() => moveFiles([item], item.canUnstage ? 'unstaged' : 'staged'))}
        hitSlop={8}
        accessibilityRole="button"
        accessibilityLabel={
          item.canUnstage
            ? t('sourceControl.fileRows.unstageFile', 'Unstage {{path}}', { path: item.path })
            : t('sourceControl.fileRows.stageFile', 'Stage {{path}}', { path: item.path })
        }
      >
        {({ pressed }) => (
          <View style={[styles.iconButton, pressed && styles.iconButtonPressed]}>
            {item.canUnstage ? (
              <Minus size={18} color={colors.textSecondary} strokeWidth={2.2} />
            ) : (
              <Plus size={18} color={colors.textSecondary} strokeWidth={2.2} />
            )}
          </View>
        )}
      </Pressable>
    ) : null
  return (
    // Discard sits behind a left swipe and still asks first; it is also on the diff screen.
    <SwipeRowActions
      enabled={!ioBusy}
      trailing={
        item.canDiscard
          ? {
              label: t('sourceControl.fileRows.discard', 'Discard'),
              accessibilityLabel: t('sourceControl.fileRows.discardFile', 'Discard {{path}}', {
                path: item.path
              }),
              icon: Undo2,
              background: colors.statusRed,
              foreground: colors.onStatusRed,
              onPress: () => setDiscardTarget(item)
            }
          : undefined
      }
    >
      {(guardPress) => (
        <Pressable
          style={[
            styles.fileRow,
            (detail || splitGitPath(item.path).folder) && styles.fileRowTwoLine,
            !item.canOpen && !hasConflictActions && styles.fileRowUnavailable
          ]}
          onPressIn={() => file && state.readDiffAhead(file)}
          onPress={guardPress(() => file && state.openDiffForFile(file))}
          disabled={!item.canOpen || ioBusy}
          // An accessible row hides nested buttons from iOS VoiceOver; conflict rows cannot open anyway.
          accessible={!hasConflictActions}
          accessibilityLabel={t(
            'sourceControl.fileRows.openChangedFile',
            'Open changed file {{path}}',
            {
              path: item.path
            }
          )}
          accessibilityHint={moveError}
        >
          {({ pressed }) => (
            <>
              {pressed && item.canOpen ? <PressWash /> : null}
              <FileRowBody
                status={item.status}
                path={item.path}
                detail={detail}
                added={item.added}
                removed={item.removed}
                trailing={
                  <>
                    {moveError ? (
                      <CircleAlert size={16} color={colors.statusRed} strokeWidth={2.2} />
                    ) : null}
                    {trailing(guardPress)}
                  </>
                }
                actions={conflictActions(guardPress)}
              />
            </>
          )}
        </Pressable>
      )}
    </SwipeRowActions>
  )
}

export function BranchFileRow({
  entry,
  state
}: {
  entry: MobileBranchEntryView
  state: Pick<FileRowState, 'busyAction' | 'openDiffForFile' | 'readDiffAhead'>
}) {
  const t = useMobileTranslation()
  const file = { kind: 'changes', filePath: entry.path, area: 'branch' } as const
  return (
    <GitFileRow
      status={entry.status}
      path={entry.path}
      oldPath={entry.oldPath}
      added={entry.added}
      removed={entry.removed}
      disabled={!entry.canOpen || state.busyAction !== null}
      dimmed={!entry.canOpen}
      onPressIn={() => state.readDiffAhead(file)}
      onPress={() => state.openDiffForFile(file)}
      accessibilityLabel={t(
        'sourceControl.fileRows.openCommittedChange',
        'Open committed change {{path}}',
        { path: entry.path }
      )}
    />
  )
}

/** A changed file that opens its diff: the Changes row without stage or discard, e.g. in a commit. */
export function GitFileRow({
  status,
  path,
  oldPath,
  added,
  removed,
  disabled,
  dimmed = false,
  onPage = false,
  onPressIn,
  onPress,
  accessibilityLabel,
  trailing
}: {
  status: GitFileStatus
  path: string
  oldPath?: string
  added?: number
  removed?: number
  disabled: boolean
  dimmed?: boolean
  /** On a grouped page, so the row takes the page's colour. */
  onPage?: boolean
  onPressIn?: () => void
  /** Omitted for a drawing that can't be pressed. */
  onPress?: () => void
  accessibilityLabel: string
  /** After the row's stats, e.g. a viewed tick. */
  trailing?: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const detail = oldPath
    ? t('sourceControl.fileRows.renamedFrom', 'from {{path}}', { path: oldPath })
    : undefined
  return (
    <Pressable
      style={[
        styles.fileRow,
        onPage && styles.fileRowOnPage,
        (oldPath || splitGitPath(path).folder) && styles.fileRowTwoLine,
        dimmed && styles.fileRowUnavailable
      ]}
      onPressIn={onPressIn}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={detail ? `${accessibilityLabel}, ${detail}` : accessibilityLabel}
    >
      {({ pressed }) => (
        <>
          {pressed && !disabled ? <PressWash /> : null}
          <FileRowBody
            status={status}
            path={path}
            detail={detail}
            added={added}
            removed={removed}
            trailing={trailing}
          />
        </>
      )}
    </Pressable>
  )
}
