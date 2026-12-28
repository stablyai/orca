import type { TaskPageGroups } from '../../task-page-groups'
import { appStoreActions } from '@/store/actions'
import { RailPageViews } from '@/components/rail-page/RailPageToolbar'
import { useTranslate } from '@/i18n/use-translate'

type Props = {
  groups: Pick<
    TaskPageGroups,
    'listOptions' | 'githubModeState' | 'githubMutations' | 'githubSearchActions'
  >
}

export function TaskPageGitHubViews({ groups }: Props): React.JSX.Element | null {
  const t = useTranslate()
  const { githubModeButtons } = groups.listOptions
  const { githubMode, setGithubMode } = groups.githubModeState
  const { activeGithubTaskKind } = groups.githubMutations
  const { handleSelectGithubTaskKind } = groups.githubSearchActions
  const { setTaskResumeState } = appStoreActions
  const selectMode = (mode: (typeof githubModeButtons)[number]['id']): void => {
    if (mode === 'project') {
      setGithubMode('project')
      setTaskResumeState({ githubMode: 'project' })
      return
    }
    setGithubMode('items')
    setTaskResumeState({ githubMode: 'items' })
    handleSelectGithubTaskKind(mode)
  }
  return (
    <RailPageViews
      label={t('auto.components.TaskPage.acef77f7ca', 'GitHub')}
      value={githubMode === 'project' ? 'project' : activeGithubTaskKind}
      onValueChange={selectMode}
      onReselect={selectMode}
      items={githubModeButtons
        .filter((mode) => mode.id !== 'project' || groups.githubModeState.projectModeVisible)
        .map((mode) => ({ value: mode.id, label: mode.label }))}
    />
  )
}
