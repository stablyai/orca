import { GitBranch, GitPullRequest } from 'lucide-react-native'
import {
  TaskProviderLogo,
  type TaskProviderLogoKind
} from '../../components/icons/TaskProviderLogo'
import type { ActionSheetAction } from '../../components/sheets/ActionSheetModal'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import {
  resolveAvailableSmartModes,
  type SourcePage
} from '../source-selection/mobile-smart-source-modes'
import type { LauncherBoxArgs } from './launcher-box-choices'

function ProviderIcon({ provider }: { provider: TaskProviderLogoKind }) {
  return <TaskProviderLogo provider={provider} size={17} color={useMobileColors().textPrimary} />
}

export function launcherAddMenu(args: LauncherBoxArgs, takesText: boolean): ActionSheetAction[][] {
  const { t, sourceAvailability, composer, selectedRepo, bots, attachments } = args
  const groups = takesText && attachments.actions.length ? [attachments.actions] : []
  if (!selectedRepo || bots.pickedKey || composer.smartNameSelection || args.groupPick.pickedName) {
    return groups
  }
  const available = resolveAvailableSmartModes(sourceAvailability)
  const links: ActionSheetAction[] = []
  function link(page: SourcePage, icon?: ActionSheetAction['icon']) {
    if (!available.includes(page.mode)) {
      return
    }
    const provider = page.mode
    links.push({
      id: page.githubType ?? page.mode,
      label: page.title,
      icon,
      renderIcon:
        icon || provider === 'branches' ? undefined : () => <ProviderIcon provider={provider} />,
      closeBeforePress: true,
      onPress: () => args.openSource(page)
    })
  }
  link({
    mode: 'github',
    githubType: 'issue',
    title: t('hostScreen.workspaceOptionControls.githubIssues', 'GitHub issues')
  })
  link(
    { mode: 'github', githubType: 'pr', title: t('tasks.options.pullRequests', 'Pull requests') },
    GitPullRequest
  )
  link({ mode: 'gitlab', title: t('newWorkspace.launcher.gitlab', 'GitLab issues and MRs') })
  link({
    mode: 'linear',
    title: t('hostScreen.workspaceOptionControls.linearIssues', 'Linear issues')
  })
  link({ mode: 'jira', title: t('hostScreen.workspaceOptionControls.jiraIssues', 'Jira issues') })
  link({ mode: 'branches', title: t('newWorkspace.launcher.branches', 'Branches') }, GitBranch)
  if (links.length) {
    groups.push(links)
  }
  return groups
}
