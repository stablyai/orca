import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { JiraUrlSourceState } from './use-jira-url-source'

export function getJiraSourceStatusMessage(
  jiraSource: JiraUrlSourceState,
  t: Translate = translate,
  /** Set when the source runs on a relayed WSL host: Jira is connected in Orca on this machine. */
  relayedWslMachine: string | null = null
): string {
  if (jiraSource.loading) {
    return t(
      'auto.components.new.workspace.SmartWorkspaceNameField.loadingJira',
      'Loading Jira issue…'
    )
  }
  switch (jiraSource.errorKind) {
    case 'disconnected':
      return relayedWslMachine
        ? t(
            'auto.components.new.workspace.SmartWorkspaceNameField.jiraDisconnectedRelayedWsl',
            'Connect Jira for this project’s WSL host in Quibo on {{machine}} to link this issue',
            { machine: relayedWslMachine }
          )
        : t(
            'auto.components.new.workspace.SmartWorkspaceNameField.jiraDisconnected',
            'Connect Jira in Settings to link this issue'
          )
    case 'site-not-connected':
      return t(
        'auto.components.new.workspace.SmartWorkspaceNameField.jiraSiteNotConnected',
        'This Jira site is not connected'
      )
    case 'update-runtime':
      return t(
        'auto.components.new.workspace.SmartWorkspaceNameField.jiraRuntimeUpdate',
        'Update the remote runtime to link Jira'
      )
    case 'read-failed':
      return t(
        'auto.components.new.workspace.SmartWorkspaceNameField.jiraReadFailed',
        'Couldn’t load this Jira issue'
      )
    case null:
      return jiraSource.accountChoices.length > 0
        ? t(
            'auto.components.new.workspace.SmartWorkspaceNameField.chooseJiraAccount',
            'Choose a Jira account'
          )
        : t('auto.components.new.workspace.SmartWorkspaceNameField.jiraLoaded', 'Jira issue loaded')
  }
}
