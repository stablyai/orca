import { GitBranch, GitCommitHorizontal } from 'lucide-react-native'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { GitConflictOperation } from '../../../../src/shared/git/status/git-status-types'
import type { MobileSourceControlState } from '../use-mobile-source-control-state'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { MotionSurface, Pressable, View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { ListRow } from '../../ui/components/ListRow'
import { ChevronDownGlyph } from '../../ui/glyphs'
import { Icon } from '../../ui/icon'
import { pressScaleStyle } from '../../ui/press'
import { useUiColors } from '../../ui/theme/use-ui-colors'

type HeaderState = Pick<
  MobileSourceControlState,
  'status' | 'branchLabel' | 'branchCompareResult' | 'busyAction' | 'openBranchPicker'
>

function operationLabel(operation: GitConflictOperation, t: Translate): string | null {
  switch (operation) {
    case 'merge':
      return t('sourceControl.changesHeader.merging', 'Merging')
    case 'rebase':
      return t('sourceControl.changesHeader.rebasing', 'Rebasing')
    case 'cherry-pick':
      return t('sourceControl.changesHeader.cherryPicking', 'Cherry-picking')
    case 'unknown':
      return null
  }
  return null
}

function syncMeta(
  status: MobileSourceControlState['status'],
  operation: GitConflictOperation | null,
  unresolved: number,
  t: Translate
): string | null {
  const paused = operation ? operationLabel(operation, t) : null
  if (paused) {
    // The count lives here; the Conflicts section lists the files and the bar has the next step.
    return unresolved > 0
      ? t('sourceControl.changesHeader.pausedToResolve', '{{operation}} · {{count}} to resolve', {
          operation: paused,
          count: unresolved
        })
      : paused
  }
  const upstream = status?.upstreamStatus
  if (!upstream) {
    return null
  }
  if (!upstream.hasUpstream) {
    return t('sourceControl.changesHeader.notPublished', 'Not published')
  }
  if (upstream.ahead > 0 && upstream.behind > 0) {
    return t('sourceControl.state.syncStatus', '{{ahead}} ahead, {{behind}} behind', upstream)
  }
  if (upstream.ahead > 0) {
    return t('sourceControl.changesHeader.notPushed', '{{count}} not pushed', {
      count: upstream.ahead
    })
  }
  if (upstream.behind > 0) {
    return t('sourceControl.changesHeader.behind', '{{count}} behind', { count: upstream.behind })
  }
  return t('sourceControl.changesHeader.upToDate', 'Up to date')
}

/** Above the Changes list: the branch and its sync state (or a paused merge's), and the Commits row. */
export function MobileSourceControlChangesHeader({
  state,
  onOpenCommits
}: {
  state: HeaderState
  onOpenCommits: () => void
}) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  const t = useMobileTranslation()
  const { status, busyAction } = state
  const rawOperation = status?.conflictOperation ?? null
  const operation = rawOperation === 'unknown' ? null : rawOperation
  const commits = state.branchCompareResult?.summary.commitsAhead ?? 0
  const unresolved =
    status?.entries.filter((entry) => entry.conflictStatus === 'unresolved').length ?? 0
  const meta = syncMeta(status, operation, unresolved, t)
  // Only what the branch line, the list and the bar don't already say. Abort is in ⋯.
  const note =
    !operation || unresolved > 0
      ? null
      : status?.didHitLimit === true
        ? // A capped listing can hide the remaining conflicts; never claim they're done.
          t(
            'sourceControl.changesHeader.conflictsMayRemain',
            'Not every file is listed, so conflicts may remain. Check on your computer.'
          )
        : operation === 'merge'
          ? null
          : // Mobile has no continue for a rebase or cherry-pick.
            t(
              'sourceControl.changesHeader.continueOnComputerShort',
              'Continue on your computer to finish.'
            )
  return (
    <View>
      <View className="flex-row items-center gap-2 px-4 pt-1">
        <Pressable
          className="min-h-11 shrink flex-row items-center"
          onPress={state.openBranchPicker}
          disabled={busyAction !== null}
          accessibilityRole="button"
          accessibilityLabel={t(
            'sourceControl.changesHeader.switchBranch',
            'Switch branch from {{branch}}',
            {
              branch: state.branchLabel
            }
          )}
        >
          {({ pressed }) => (
            <MotionSurface
              className="shrink flex-row items-center gap-2"
              style={pressScaleStyle(pressed, reduceMotion)}
            >
              <Icon icon={GitBranch} size={16} color={colors.mutedForeground} />
              <Text variant="mono" className="shrink" numberOfLines={1}>
                {state.branchLabel}
              </Text>
              <Icon icon={ChevronDownGlyph} size={16} color={colors.faintForeground} />
            </MotionSurface>
          )}
        </Pressable>
        {meta ? (
          <Text variant="footnote" tone="muted" className="ml-auto">
            {meta}
          </Text>
        ) : null}
      </View>
      {note ? (
        <Text variant="footnote" tone="muted" className="px-4 pb-2">
          {note}
        </Text>
      ) : null}
      {commits > 0 ? (
        <ListRow
          leading={{ kind: 'icon', icon: GitCommitHorizontal }}
          title={
            commits === 1
              ? t('sourceControl.changesHeader.commits_one', '{{count}} commit', { count: commits })
              : t('sourceControl.changesHeader.commits_other', '{{count}} commits', {
                  count: commits
                })
          }
          navigates
          onPress={onOpenCommits}
        />
      ) : null}
    </View>
  )
}
