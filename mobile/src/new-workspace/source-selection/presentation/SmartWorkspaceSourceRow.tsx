import { branchRefLabel } from '../../../../../src/shared/git/refs/branch-ref-label'
import { GitBranch, Sparkles } from 'lucide-react-native'
import type { SmartWorkspaceSourceRow as SourceRow } from '../../../../../src/shared/new-workspace/smart-workspace-source-results'
import type { Translate } from '../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { TaskProviderLogo } from '../../../components/icons/TaskProviderLogo'
import { Icon } from '../../../ui/icon'
import { ListRow } from '../../../ui/components/ListRow'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import type { UiColors } from '../../../ui/theme/tokens'

type Props = {
  row: SourceRow
  onPress: () => void
}

type RowContent = {
  icon: React.ReactNode
  title: string
  subtitle?: string
  status?: string
}

function resolveRowContent(row: SourceRow, t: Translate, colors: UiColors): RowContent {
  switch (row.kind) {
    case 'use-name':
      return {
        icon: <Icon icon={Sparkles} size={24} color={colors.mutedForeground} />,
        title: t('components.smartWorkspaceSourceRow.useName', 'Use "{{name}}"', {
          name: row.name
        }),
        subtitle: t('components.smartWorkspaceSourceRow.nameWorkspace', 'Name this workspace')
      }
    case 'create-branch':
      return {
        icon: <Icon icon={GitBranch} size={24} color={colors.brandText} />,
        title: t('components.smartWorkspaceSourceRow.createBranch', 'Create branch "{{name}}"', {
          name: row.name
        }),
        subtitle: t('components.smartWorkspaceSourceRow.newBranch', 'New branch')
      }
    case 'github':
      return {
        icon: <TaskProviderLogo provider="github" size={24} color={colors.mutedForeground} />,
        title: row.item.title,
        subtitle:
          row.item.type === 'pr'
            ? t('components.smartWorkspaceSourceRow.pullRequest', 'PR #{{number}}', {
                number: row.item.number
              })
            : t('components.smartWorkspaceSourceRow.issue', 'Issue #{{number}}', {
                number: row.item.number
              }),
        status: row.item.state
      }
    case 'gitlab':
      return {
        icon: <TaskProviderLogo provider="gitlab" size={24} color={colors.mutedForeground} />,
        title: row.item.title,
        subtitle:
          row.item.type === 'mr'
            ? t('components.smartWorkspaceSourceRow.mergeRequest', 'MR !{{number}}', {
                number: row.item.number
              })
            : t('components.smartWorkspaceSourceRow.issue', 'Issue #{{number}}', {
                number: row.item.number
              }),
        status: row.item.state
      }
    case 'branch':
      return {
        icon: <Icon icon={GitBranch} size={24} color={colors.mutedForeground} />,
        title: row.label ?? branchRefLabel(row.refName),
        subtitle:
          row.localBranchName !== branchRefLabel(row.refName) ? row.localBranchName : undefined
      }
    case 'linear':
      return {
        icon: <TaskProviderLogo provider="linear" size={24} color={colors.mutedForeground} />,
        title: row.issue.title,
        subtitle: `${row.issue.identifier} · ${row.issue.team?.key ?? 'Linear'}`,
        status: row.issue.state?.name
      }
    case 'jira':
      return {
        icon: <TaskProviderLogo provider="jira" size={24} color={colors.mutedForeground} />,
        title: row.issue.title,
        subtitle: `${row.issue.key} · ${row.issue.project?.key ?? 'Jira'}`,
        status: row.issue.status?.name
      }
  }
}

// CSS capitalize, as the old pill drew a host's lowercase states ("open" → "Open").
function capitalizeWords(text: string): string {
  return text.replace(
    /(^|\s)(\S)/g,
    (_match, space: string, first: string) => space + first.toUpperCase()
  )
}

export function SmartWorkspaceSourceRow({ row, onPress }: Props) {
  const t = useMobileTranslation()
  const colors = useUiColors()
  const content = resolveRowContent(row, t, colors)
  return (
    <ListRow
      title={content.title}
      subtitle={content.subtitle}
      leading={{ kind: 'custom', width: 24, node: content.icon }}
      {...(content.status
        ? { status: { label: capitalizeWords(content.status), tone: 'neutral' as const } }
        : {})}
      onPress={onPress}
    />
  )
}
