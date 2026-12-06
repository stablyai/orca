import type { ReactNode } from 'react'
import { StyleSheet } from 'react-native'
import { SwipeRowActions } from '../../components/list/SwipeRowActions'
import { Minus, Plus, Undo2 } from 'lucide-react-native'
import { STATUS_LABELS } from '../../../../src/shared/git/status/git-status-labels'
import type {
  GitConflictKind,
  GitFileStatus
} from '../../../../src/shared/git/status/git-status-types'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { MobileDiffLineStats } from '../review/diff-screen/MobileDiffReviewFileSummary'
import type {
  MobileBranchEntryView,
  MobileGitStatusEntryView
} from './mobile-source-control-screen-state'
import type { MobileSourceControlState } from '../use-mobile-source-control-state'
import { mobileConflictResolutionLabel } from '../conflicts/mobile-source-control-conflict-actions'
import { getUnstageablePaths } from './mobile-git-status'
import { gitFileStatusTone, toneTextTone } from '../review/status/pr-status-tone'
import { MiddleCutName } from './MiddleCutName'
import { cn, MotionSurface, Pressable, View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { Spinner } from '../../ui/components/Progress'
import { Icon } from '../../ui/icon'
import { pressFillStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'

export type FileRowState = Pick<
  MobileSourceControlState,
  'busyAction' | 'openDiffForFile' | 'resolveConflict' | 'runGitAction' | 'setDiscardTarget'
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

// Where the name starts: the 16 margin, the 24 status slot, then 12.
const FILE_ROW_TEXT_INSET = 52

/** Status letter, file name over its folder, then the row's stats and action. */
function FileRowBody({
  status,
  path,
  detail,
  added,
  removed,
  dimmed = false,
  separator = true,
  trailing,
  actions
}: {
  status: GitFileStatus
  path: string
  /** Leads the folder line, e.g. a conflict kind or a rename source. */
  detail?: string
  added?: number
  removed?: number
  /** Can't be opened: dimmed to faint, kept in place. */
  dimmed?: boolean
  /** The hairline under the row; the last row in a card draws none. */
  separator?: boolean
  trailing?: ReactNode
  /** Wrapping buttons under the name, e.g. a conflict's resolutions, so the name keeps its width. */
  actions?: ReactNode
}) {
  const { name, folder } = splitGitPath(path)
  const subtitle = detail ? (folder ? `${detail} · ${folder}` : detail) : folder
  return (
    <>
      <View className="w-6 items-center">
        <Text
          variant="mono"
          weight="semibold"
          tone={dimmed ? 'faint' : toneTextTone(gitFileStatusTone(status))}
        >
          {STATUS_LABELS[status]}
        </Text>
      </View>
      <View className="min-w-0 flex-1 py-3">
        <MiddleCutName
          name={name}
          tone={dimmed ? 'faint' : status === 'deleted' ? 'muted' : 'foreground'}
          className={status === 'deleted' ? 'line-through' : undefined}
        />
        {subtitle ? (
          <Text variant="subhead" tone={dimmed ? 'faint' : 'muted'} numberOfLines={1}>
            {subtitle}
          </Text>
        ) : null}
        {actions ? <View className="flex-row flex-wrap gap-2 pt-2">{actions}</View> : null}
      </View>
      <MobileDiffLineStats added={added} removed={removed} />
      {trailing}
      {separator ? (
        <View
          pointerEvents="none"
          className="absolute right-0 bottom-0 bg-separator"
          style={{ left: FILE_ROW_TEXT_INSET, height: StyleSheet.hairlineWidth }}
        />
      ) : null}
    </>
  )
}

// A row: ListRow's 16 inset and 12 gap; a trailing 44 button sits 4 from the edge.
const ROW_CLASS = 'min-h-11 flex-row items-center gap-3 pl-4'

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
export function InertChangeFileRow({
  item,
  separator = true
}: {
  item: MobileGitStatusEntryView
  /** The last row of a section draws no hairline. */
  separator?: boolean
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const detail = changeRowDetail(item, t)
  const hasButton = item.canUnstage || item.canStage
  return (
    <View className={cn(ROW_CLASS, 'bg-background', hasButton ? 'pr-1' : 'pr-4')}>
      <FileRowBody
        status={item.status}
        path={item.path}
        detail={detail}
        added={item.added}
        removed={item.removed}
        separator={separator}
        trailing={
          hasButton ? (
            <View className="size-11 items-center justify-center">
              <Icon icon={item.canUnstage ? Minus : Plus} size={24} color={colors.foreground} />
            </View>
          ) : null
        }
      />
    </View>
  )
}

export function ChangeFileRow({
  item,
  state,
  separator = true
}: {
  item: MobileGitStatusEntryView
  state: FileRowState
  /** The last row of a section draws no hairline. */
  separator?: boolean
}) {
  const colors = useUiColors()
  const t = useMobileTranslation()
  const { busyAction, openDiffForFile, resolveConflict, runGitAction, setDiscardTarget } = state
  const rowBusy =
    busyAction === item.stageActionId ||
    busyAction === item.unstageActionId ||
    busyAction === item.discardActionId ||
    busyAction === item.resolveActionId
  const ioBusy = busyAction !== null
  const hasConflictActions = item.conflictResolutions.length > 0
  const detail = changeRowDetail(item, t)
  const stage = () => void runGitAction(item.stageActionId, 'git.stage', { filePath: item.path })
  const unstage = () => {
    const filePaths = getUnstageablePaths([item])
    void (filePaths.length > 1
      ? runGitAction(item.unstageActionId, 'git.bulkUnstage', { filePaths })
      : runGitAction(item.unstageActionId, 'git.unstage', { filePath: item.path }))
  }
  // Every press in the row goes through the swipe's guard, so a drag never also presses a button.
  const conflictActions = (guard: (onPress: () => void) => () => void) =>
    !rowBusy && hasConflictActions
      ? item.conflictResolutions.map((resolution) => (
          <Button
            key={resolution}
            label={mobileConflictResolutionLabel(resolution, t)}
            variant="secondary"
            size="sm"
            disabled={ioBusy}
            onPress={guard(() => void resolveConflict(item, resolution))}
            accessibilityLabel={t(
              'sourceControl.conflictActions.resolveFile',
              '{{action}}: {{path}}',
              {
                action: mobileConflictResolutionLabel(resolution, t),
                path: item.path
              }
            )}
          />
        ))
      : null
  const hasButton = rowBusy || (!hasConflictActions && (item.canUnstage || item.canStage))
  const trailing = (guard: (onPress: () => void) => () => void) =>
    rowBusy ? (
      // In the button's box, so the row keeps its height while the action runs.
      <View className="size-11 items-center justify-center">
        <Spinner />
      </View>
    ) : !hasConflictActions && (item.canUnstage || item.canStage) ? (
      <IconButton
        icon={item.canUnstage ? Minus : Plus}
        disabled={ioBusy}
        onPress={guard(item.canUnstage ? unstage : stage)}
        accessibilityLabel={
          item.canUnstage
            ? t('sourceControl.fileRows.unstageFile', 'Unstage {{path}}', { path: item.path })
            : t('sourceControl.fileRows.stageFile', 'Stage {{path}}', { path: item.path })
        }
      />
    ) : null
  const openable = item.canOpen && !ioBusy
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
              background: colors.danger,
              foreground: colors.brandForeground,
              onPress: () => setDiscardTarget(item)
            }
          : undefined
      }
    >
      {(guardPress) => (
        <Pressable
          className={cn(ROW_CLASS, 'bg-background', hasButton ? 'pr-1' : 'pr-4')}
          onPress={guardPress(() => {
            if (item.area !== undefined) {
              openDiffForFile({ kind: 'changes', filePath: item.path, area: item.area })
            }
          })}
          disabled={!openable}
          // An accessible row hides nested buttons from iOS VoiceOver; conflict rows cannot open anyway.
          accessible={!hasConflictActions}
          accessibilityLabel={t(
            'sourceControl.fileRows.openChangedFile',
            'Open changed file {{path}}',
            {
              path: item.path
            }
          )}
        >
          {({ pressed }) => (
            <>
              <PressWash pressed={pressed && item.canOpen} />
              <FileRowBody
                status={item.status}
                path={item.path}
                detail={detail}
                added={item.added}
                removed={item.removed}
                dimmed={!item.canOpen && !hasConflictActions}
                separator={separator}
                trailing={trailing(guardPress)}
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
  state,
  separator = true
}: {
  entry: MobileBranchEntryView
  state: Pick<FileRowState, 'busyAction' | 'openDiffForFile'>
  /** The last row of a section draws no hairline. */
  separator?: boolean
}) {
  const t = useMobileTranslation()
  return (
    <GitFileRow
      status={entry.status}
      path={entry.path}
      oldPath={entry.oldPath}
      added={entry.added}
      removed={entry.removed}
      disabled={!entry.canOpen || state.busyAction !== null}
      dimmed={!entry.canOpen}
      separator={separator}
      onPress={() =>
        state.openDiffForFile({ kind: 'changes', filePath: entry.path, area: 'branch' })
      }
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
  separator = true,
  onPress,
  accessibilityLabel
}: {
  status: GitFileStatus
  path: string
  oldPath?: string
  added?: number
  removed?: number
  disabled: boolean
  dimmed?: boolean
  /** In a grouped page's card, so the row takes the card's colour. */
  onPage?: boolean
  separator?: boolean
  /** Omitted for a drawing that can't be pressed. */
  onPress?: () => void
  accessibilityLabel: string
}) {
  const t = useMobileTranslation()
  return (
    <Pressable
      className={cn(ROW_CLASS, 'pr-4', !onPage && 'bg-background')}
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
    >
      {({ pressed }) => (
        <>
          <PressWash pressed={pressed && !disabled} />
          <FileRowBody
            status={status}
            path={path}
            detail={
              oldPath
                ? t('sourceControl.fileRows.renamedFrom', 'from {{path}}', { path: oldPath })
                : undefined
            }
            added={added}
            removed={removed}
            dimmed={dimmed}
            separator={separator}
          />
        </>
      )}
    </Pressable>
  )
}

// The row stays opaque (Discard waits behind it), so the press is a fill-pressed layer over it.
function PressWash({ pressed }: { pressed: boolean }) {
  const colors = useUiColors()
  return (
    <MotionSurface
      pointerEvents="none"
      className="absolute inset-0"
      style={pressFillStyle(pressed, colors.fillPressed)}
    />
  )
}
