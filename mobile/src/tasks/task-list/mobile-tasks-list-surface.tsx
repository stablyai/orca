import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { MobileColorScheme } from '../../theme/mobile-theme'
import { TaskProviderLogo } from '../../components/icons/TaskProviderLogo'
import { renderMobileTasksGitHubProjectList } from '../project-board/mobile-tasks-github-project-list'
import { renderMobileTasksLinearList } from '../providers/linear/mobile-tasks-linear-list'
import { renderMobileTasksProviderItemList } from './mobile-tasks-provider-item-list'
import { JiraConnectPrompt } from '../providers/JiraConnectPrompt'
import { jiraComputerName } from '../providers/jira/jira-setup-computer-name'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { renderMobileTasksSupportState } from './mobile-tasks-list-state'

export function renderMobileTasksListSurface(
  model: ConnectionPresentationModel,
  colorScheme: MobileColorScheme,
  bottomBarHeight: number
) {
  const { t, colors } = model
  const {
    githubMode,
    linearConnected,
    jiraConnection,
    refreshJiraConnection,
    jiraConnectSupported,
    jiraSetup,
    setError,
    provider,
    setLinearApiKeyDraft,
    setLinearConnectError,
    setLinearConnectState,
    setShowLinearConnect,
    bindLinearAccountHost,
    showsKeptRows,
    taskUiReady,
    tasksSupported
  } = model
  // Kept rows are drawn as they were, ahead of connection prompts that a dropped connection resets.
  return provider === 'jira' && jiraSetup.unresolved ? (
    <MobileStateView
      title={t('tasks.jiraConnect.unconfirmedTitle', 'Jira setup unconfirmed')}
      message={t('tasks.jiraConnect.unconfirmedMessage', 'Couldn’t confirm Jira on {{computer}}.', {
        computer: jiraComputerName(t, jiraSetup.unresolved.destination.label)
      })}
      action={{
        label: t('tasks.jiraConnect.reviewSetup', 'Review Jira setup'),
        onPress: jiraSetup.open
      }}
      bottomInset={bottomBarHeight}
    />
  ) : showsKeptRows ? (
    renderMobileTasksNonProjectLists(model, colorScheme, bottomBarHeight)
  ) : !tasksSupported ? (
    renderMobileTasksSupportState(model, bottomBarHeight)
  ) : provider === 'jira' && !jiraConnection.connected ? (
    <JiraConnectPrompt
      credentialError={jiraConnection.credentialError}
      unavailableReason={jiraConnection.unavailableReason}
      disabled={!taskUiReady}
      bottomInset={bottomBarHeight}
      onConnect={
        jiraConnectSupported
          ? () => {
              setError('')
              jiraSetup.open()
            }
          : null
      }
      onCheckAgain={() => {
        void refreshJiraConnection().catch((err: unknown) => {
          setError(
            err instanceof Error
              ? err.message
              : t('tasks.listSurface.jiraStatusFailed', 'Failed to read Jira status')
          )
        })
      }}
    />
  ) : provider === 'linear' && !linearConnected ? (
    <MobileStateView
      iconElement={<TaskProviderLogo provider="linear" size={24} color={colors.textMuted} />}
      title={t('tasks.listSurface.connectLinearTitle', 'Connect your Linear account')}
      message={t(
        'tasks.listSurface.connectLinearMessage',
        'Browse and start work on your assigned Linear issues directly from Tasks.'
      )}
      action={
        taskUiReady
          ? {
              label: t('tasks.listSurface.connectLinearButton', 'Connect Linear'),
              onPress: () => {
                setError('')
                setLinearApiKeyDraft('')
                setLinearConnectState('idle')
                setLinearConnectError('')
                bindLinearAccountHost()
                setShowLinearConnect(true)
              }
            }
          : null
      }
      bottomInset={bottomBarHeight}
    />
  ) : provider === 'github' && githubMode === 'project' ? (
    renderMobileTasksGitHubProjectList(model, colorScheme, bottomBarHeight)
  ) : (
    renderMobileTasksNonProjectLists(model, colorScheme, bottomBarHeight)
  )
}

export function renderMobileTasksNonProjectLists(
  model: ConnectionPresentationModel,
  colorScheme: MobileColorScheme,
  bottomBarHeight: number
) {
  const { provider } = model
  return provider === 'linear'
    ? renderMobileTasksLinearList(model, colorScheme, bottomBarHeight)
    : renderMobileTasksProviderItemList(model, colorScheme, bottomBarHeight)
}
