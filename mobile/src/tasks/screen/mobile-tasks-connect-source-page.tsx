import { ListGroup, ListRow } from '../../components/list/ListGroup'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { PROVIDER_LABELS } from '../task-list/mobile-task-view-options'
import { connectableTaskSources } from './mobile-tasks-filter-sources'

/** The sources not connected yet: Linear and Jira sign in here, GitHub and GitLab on the computer. */
export function ConnectSourcePage({ model }: { model: ConnectionPresentationModel }) {
  const t = useMobileTranslation()
  const {
    jiraConnection: { credentialError, unavailableReason },
    jiraConnectSupported,
    setError
  } = model
  const connectLinear = () => {
    setError('')
    model.setLinearApiKeyDraft('')
    model.setLinearConnectState('idle')
    model.setLinearConnectError('')
    model.bindLinearAccountHost()
    model.setShowFilterSheet(false)
    model.setShowLinearConnect(true)
  }
  const connectJira = () => {
    setError('')
    model.bindJiraAccountHost()
    model.setShowFilterSheet(false)
    model.setShowJiraConnect(true)
  }
  const checkJira = () => {
    void model.refreshJiraConnection().catch((err: unknown) => {
      setError(
        err instanceof Error
          ? err.message
          : t('tasks.listSurface.jiraStatusFailed', 'Failed to read Jira status')
      )
    })
  }
  const sources = connectableTaskSources(model)
  const jiraNote =
    unavailableReason ??
    (credentialError
      ? t(
          'components.jiraConnectPrompt.credentialUnreadable',
          'Jira is saved but unreadable: {{credentialError}}',
          { credentialError }
        )
      : jiraConnectSupported
        ? null
        : t(
            'components.jiraConnectPrompt.connectHint',
            'Add your Jira site in Orca desktop under Settings → Integrations, then check again.'
          ))
  const jiraOnPhone = jiraConnectSupported && !unavailableReason
  return (
    <>
      <ListGroup>
        {sources.includes('github') ? (
          <ListRow
            key="github"
            title={PROVIDER_LABELS.github}
            subtitle={t(
              'tasks.connectSource.githubHint',
              'Install gh on your computer and sign in there.'
            )}
          />
        ) : null}
        {sources.includes('linear') ? (
          <ListRow key="linear" title={PROVIDER_LABELS.linear} navigates onPress={connectLinear} />
        ) : null}
        {sources.includes('jira') ? (
          <ListRow
            key="jira"
            title={PROVIDER_LABELS.jira}
            value={
              jiraOnPhone ? undefined : t('components.jiraConnectPrompt.checkAgain', 'Check again')
            }
            navigates={jiraOnPhone}
            onPress={jiraOnPhone ? connectJira : checkJira}
          />
        ) : null}
        {sources.includes('gitlab') ? (
          <ListRow
            key="gitlab"
            title={PROVIDER_LABELS.gitlab}
            subtitle={t(
              'tasks.connectSource.gitlabHint',
              'Install glab on your computer and sign in there.'
            )}
          />
        ) : null}
      </ListGroup>
      {sources.includes('jira') && jiraNote ? <SettingsNote>{jiraNote}</SettingsNote> : null}
    </>
  )
}
