import { ActivityIndicator, Pressable, Text, View } from 'react-native'
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  GitBranch,
  GitCommitHorizontal
} from 'lucide-react-native'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import type { Translate } from '../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { GitConflictOperation } from '../../../../src/shared/git/status/git-status-types'
import { branchWorkText } from './branch-work'
import type { MobileSourceControlState } from '../use-mobile-source-control-state'
import { stylesSheet } from '../mobile-source-control-styles'
import { useThemedStyles } from '../../theme/themed-styles'

type HeaderState = Pick<
  MobileSourceControlState,
  'status' | 'branchLabel' | 'commitCount' | 'busyAction' | 'openBranchPicker'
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

type SyncMeta =
  | { kind: 'text'; text: string }
  /** Commits to push (↑) and to pull (↓); the sentence is what a screen reader hears. */
  | { kind: 'counts'; ahead: number; behind: number; label: string }

function syncMeta(
  status: MobileSourceControlState['status'],
  operation: GitConflictOperation | null,
  unresolved: number,
  t: Translate
): SyncMeta | null {
  const paused = operation ? operationLabel(operation, t) : null
  if (paused) {
    // The count lives here; the Conflicts section lists the files and the bar has the next step.
    return {
      kind: 'text',
      text:
        unresolved > 0
          ? t(
              'sourceControl.changesHeader.pausedToResolve',
              '{{operation}} · {{count}} to resolve',
              {
                operation: paused,
                count: unresolved
              }
            )
          : paused
    }
  }
  const upstream = status?.upstreamStatus
  if (!upstream) {
    return null
  }
  if (!upstream.hasUpstream) {
    return { kind: 'text', text: t('sourceControl.changesHeader.notPublished', 'Not published') }
  }
  const { ahead, behind } = upstream
  if (ahead > 0 || behind > 0) {
    const label =
      ahead > 0 && behind > 0
        ? t('sourceControl.state.syncStatus', '{{ahead}} ahead, {{behind}} behind', upstream)
        : ahead > 0
          ? t('sourceControl.changesHeader.notPushed', '{{count}} not pushed', { count: ahead })
          : t('sourceControl.changesHeader.behind', '{{count}} behind', { count: behind })
    return { kind: 'counts', ahead, behind, label }
  }
  return { kind: 'text', text: t('sourceControl.changesHeader.upToDate', 'Up to date') }
}

/** Above the Changes list: the branch and its sync state (or a paused merge's), and the Commits row. */
export function MobileSourceControlChangesHeader({
  state,
  onOpenCommits
}: {
  state: HeaderState
  onOpenCommits: () => void
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { status, busyAction } = state
  const rawOperation = status?.conflictOperation ?? null
  const operation = rawOperation === 'unknown' ? null : rawOperation
  const commits = state.commitCount ?? 0
  const unresolved =
    status?.entries.filter((entry) => entry.conflictStatus === 'unresolved').length ?? 0
  const work = branchWorkText(busyAction, t)
  const meta: SyncMeta | null = !work
    ? syncMeta(status, operation, unresolved, t)
    : work.place === 'sync'
      ? { kind: 'text', text: work.text }
      : null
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
      <View aria-live="polite" pointerEvents="none" style={styles.workLiveRegion}>
        {work ? <Text>{work.text}</Text> : null}
      </View>
      <View style={styles.statusLine}>
        <Pressable
          style={({ pressed }) => [styles.branchButton, pressed && styles.sectionActionPressed]}
          onPress={state.openBranchPicker}
          disabled={busyAction !== null}
          accessibilityRole="button"
          accessibilityState={{ busy: work !== null, disabled: busyAction !== null }}
          accessibilityLabel={
            work?.text ??
            t('sourceControl.changesHeader.switchBranch', 'Switch branch from {{branch}}', {
              branch: state.branchLabel
            })
          }
        >
          <GitBranch size={15} color={colors.textSecondary} strokeWidth={2.1} />
          <Text style={styles.branchText} numberOfLines={1}>
            {work?.place === 'branch' ? work.text : state.branchLabel}
          </Text>
          {work ? (
            <ActivityIndicator size={14} color={colors.textSecondary} />
          ) : (
            <ChevronDown size={14} color={colors.textMuted} strokeWidth={2.2} />
          )}
        </Pressable>
        {meta?.kind === 'text' ? <Text style={styles.syncText}>{meta.text}</Text> : null}
        {meta?.kind === 'counts' ? (
          <View style={styles.syncCounts} accessible accessibilityLabel={meta.label}>
            {meta.ahead > 0 ? (
              <View style={styles.syncCount}>
                <ArrowUp size={13} color={colors.textSecondary} strokeWidth={2.2} />
                <Text style={styles.syncCountText}>{meta.ahead}</Text>
              </View>
            ) : null}
            {meta.behind > 0 ? (
              <View style={styles.syncCount}>
                <ArrowDown size={13} color={colors.textSecondary} strokeWidth={2.2} />
                <Text style={styles.syncCountText}>{meta.behind}</Text>
              </View>
            ) : null}
          </View>
        ) : null}
      </View>
      {note ? <Text style={styles.conflictNote}>{note}</Text> : null}
      {/* Always there, so a count that lands later moves nothing under it. */}
      <Pressable
        style={({ pressed }) => [styles.commitsRow, pressed && styles.commitsRowPressed]}
        onPress={onOpenCommits}
        accessibilityRole="button"
      >
        <GitCommitHorizontal size={16} color={colors.textSecondary} strokeWidth={2.1} />
        <Text style={styles.commitsRowText}>
          {commits === 0
            ? t('sourceControl.commits.title', 'Commits')
            : commits === 1
              ? t('sourceControl.changesHeader.commits_one', '{{count}} commit', { count: commits })
              : t('sourceControl.changesHeader.commits_other', '{{count}} commits', {
                  count: commits
                })}
        </Text>
        <ChevronRight size={16} color={colors.textMuted} strokeWidth={2.2} />
      </Pressable>
    </View>
  )
}
