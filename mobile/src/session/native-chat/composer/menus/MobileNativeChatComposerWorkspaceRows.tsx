import { Pressable, Text, View } from 'react-native'
import { Folder, FolderGit2, GitBranch, GitBranchPlus } from 'lucide-react-native'
import {
  formatShortDisplayPath,
  type WorkspacePickerRepoItem,
  type WorkspacePickerWorktreeItem
} from '../../../../../../src/shared/bots/bot-workspace-picker-search'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing, type, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

export type WorkspaceMenuRow =
  | { kind: 'workspace-repo'; id: string; repo: WorkspacePickerRepoItem }
  | {
      kind: 'workspace-worktree'
      id: string
      worktree: WorkspacePickerWorktreeItem
      showRepoLabel: boolean
    }
  | { kind: 'workspace-new-worktree'; id: string; repo?: WorkspacePickerRepoItem }
  | { kind: 'workspace-scope-toggle'; id: string; repoName: string; showAllRepos: boolean }
  | { kind: 'workspace-empty'; id: string; command: 'repo' | 'worktree'; loading: boolean }

export function isWorkspaceMenuRow(row: { kind: string }): row is WorkspaceMenuRow {
  return (
    row.kind === 'workspace-repo' ||
    row.kind === 'workspace-worktree' ||
    row.kind === 'workspace-new-worktree' ||
    row.kind === 'workspace-scope-toggle' ||
    row.kind === 'workspace-empty'
  )
}

export function MobileNativeChatComposerWorkspaceRow({
  row,
  onPick
}: {
  row: WorkspaceMenuRow
  onPick: (row: WorkspaceMenuRow) => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()

  if (row.kind === 'workspace-empty') {
    const label = row.loading
      ? t('components.native-chat.workspacePicker.loading', 'Loading…')
      : row.command === 'repo'
        ? t('components.native-chat.workspacePicker.noRepos', 'No matching repositories found')
        : t('components.native-chat.workspacePicker.noWorktrees', 'No matching worktrees found')
    return (
      <View style={styles.row}>
        <Text style={styles.description}>{label}</Text>
      </View>
    )
  }

  if (row.kind === 'workspace-scope-toggle') {
    return (
      <Pressable
        accessibilityRole="button"
        style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
        onPress={() => onPick(row)}
      >
        <View style={styles.body}>
          <Text style={styles.description}>
            {row.showAllRepos
              ? t('components.native-chat.workspacePicker.filterToRepo', 'Filter to {{repo}}', {
                  repo: row.repoName
                })
              : t(
                  'components.native-chat.workspacePicker.showingInRepoTapAll',
                  'Showing worktrees in {{repo}} · Tap to show all',
                  { repo: row.repoName }
                )}
          </Text>
        </View>
      </Pressable>
    )
  }

  if (row.kind === 'workspace-repo') {
    const Icon = row.repo.kind === 'folder' ? Folder : FolderGit2
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={row.repo.displayName}
        style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
        onPress={() => onPick(row)}
      >
        <Icon size={16} color={colors.textSecondary} strokeWidth={2} style={styles.icon} />
        <View style={styles.body}>
          <Text style={[styles.name, styles.memberName]} numberOfLines={1}>
            {row.repo.displayName}
          </Text>
          <Text style={styles.description} numberOfLines={1}>
            {formatShortDisplayPath(row.repo.path)}
          </Text>
        </View>
      </Pressable>
    )
  }

  if (row.kind === 'workspace-worktree') {
    const Icon = row.worktree.isFolderWorkspace ? Folder : GitBranch
    const primary = row.worktree.branch || row.worktree.displayName
    const shortPath = formatShortDisplayPath(row.worktree.path)
    const repoLabel = row.worktree.isFolderWorkspace
      ? t('components.native-chat.workspacePicker.folderLabel', 'Folder')
      : row.worktree.repoName
    const subtitle = row.showRepoLabel && repoLabel ? `${repoLabel} · ${shortPath}` : shortPath
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={primary}
        style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
        onPress={() => onPick(row)}
      >
        <Icon size={16} color={colors.textSecondary} strokeWidth={2} style={styles.icon} />
        <View style={styles.body}>
          <Text style={[styles.name, styles.code]} numberOfLines={1}>
            {primary}
          </Text>
          <Text style={styles.description} numberOfLines={1}>
            {subtitle}
          </Text>
        </View>
      </Pressable>
    )
  }

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t(
        'components.native-chat.workspacePicker.createNewWorktree',
        'Create new worktree…'
      )}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
      onPress={() => onPick(row)}
    >
      <GitBranchPlus size={16} color={colors.textSecondary} strokeWidth={2} style={styles.icon} />
      <View style={styles.body}>
        <Text style={[styles.name, styles.memberName]} numberOfLines={1}>
          {t('components.native-chat.workspacePicker.createNewWorktree', 'Create new worktree…')}
        </Text>
        <Text style={styles.description} numberOfLines={1}>
          {row.repo
            ? t(
                'components.native-chat.workspacePicker.createNewWorktreeInRepo',
                'Start a worker in a new worktree for {{repo}}',
                { repo: row.repo.displayName }
              )
            : t(
                'components.native-chat.workspacePicker.createNewWorktreeAny',
                'Ask the bot to create a new worktree for this task'
              )}
        </Text>
      </View>
    </Pressable>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  row: {
    flexDirection: 'row',
    gap: 10,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    minHeight: 44
  },
  rowPressed: {
    backgroundColor: colors.translucentFill
  },
  icon: {
    marginTop: 2
  },
  body: {
    flex: 1,
    minWidth: 0,
    gap: 2
  },
  name: {
    flexShrink: 1,
    color: colors.textPrimary
  },
  code: {
    fontFamily: typography.monoFamily,
    fontSize: 13.5
  },
  memberName: {
    ...type.rowTitle
  },
  description: {
    color: colors.textMuted,
    fontSize: 12.5,
    lineHeight: 17
  }
}))
