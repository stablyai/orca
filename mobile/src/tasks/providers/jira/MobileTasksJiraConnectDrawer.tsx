import { useRef } from 'react'
import { View, type TextInputInstance } from 'react-native'
import type { ConnectionPresentationModel } from '../../screen-state/use-mobile-tasks-connection-presentation'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import type { Translate } from '../../../i18n/mobile-i18n'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { groupFieldStylesSheet } from '../../../components/composer-input/composer-input-styles'
import { TextField } from '../../../components/composer-input/TextField'
import { ListGroup, ListRow } from '../../../components/list/ListGroup'
import { SheetHeader } from '../../../components/nav-bar/SheetHeader'
import { SettingsNote, SettingsSection } from '../../../settings/settings-screen-frame'
import { openExternalLink } from '../../../platform/external-links/external-link'
import { useThemedStyles } from '../../../theme/themed-styles'

type DrawerModel = Pick<ConnectionPresentationModel, 'jiraSetup' | 'refreshJiraConnection'>

export function renderMobileTasksJiraConnectDrawer(model: DrawerModel) {
  return <MobileTasksJiraConnectDrawer model={model} />
}

function MobileTasksJiraConnectDrawer({ model }: { model: DrawerModel }) {
  const { jiraSetup, refreshJiraConnection } = model
  const { view, draft } = jiraSetup
  const t = useMobileTranslation()
  const groupFieldStyles = useThemedStyles(groupFieldStylesSheet)
  const emailRef = useRef<TextInputInstance>(null)
  const tokenRef = useRef<TextInputInstance>(null)
  const editing = view.kind === 'form' && view.stage === 'editing'
  const sending = view.kind === 'form' && view.stage === 'sending'
  const ready =
    editing && Boolean(draft.siteUrl.trim() && draft.email.trim() && draft.apiToken.trim())
  const close = () => {
    jiraSetup.close()
    if (view.kind === 'attempt' && view.attempt.outcome === 'connected') {
      void refreshJiraConnection().catch(() => {})
    }
  }
  return (
    <BottomDrawer visible={view.kind !== 'closed'} dismissible={!sending} onClose={close}>
      <SheetHeader
        title={t('tasks.jiraConnect.title', 'Connect Jira')}
        leading={{
          label:
            view.kind === 'attempt' ? t('common.close', 'Close') : t('common.cancel', 'Cancel'),
          onPress: close,
          disabled: sending
        }}
        trailing={
          view.kind === 'form'
            ? {
                label: t('tasks.tasksCreateDrawers.connect', 'Connect'),
                onPress: () => void jiraSetup.submit(),
                disabled: !ready,
                busy: !editing
              }
            : undefined
        }
      />
      {view.kind === 'opening' ? (
        <SettingsNote alert>
          {t('tasks.jiraConnect.verifyingDestination', 'Verifying the computer…')}
        </SettingsNote>
      ) : null}
      {view.kind === 'form' ? (
        <>
          <SettingsNote>
            {t('tasks.jiraConnect.storedOnComputer', 'Stored on {{computer}}', {
              computer: view.destination.label
            })}
          </SettingsNote>
          <ListGroup style={groupFieldStyles.underHeader}>
            <View>
              <TextField
                value={draft.siteUrl}
                onChangeText={(value) => jiraSetup.edit('siteUrl', value)}
                placeholder={t('tasks.jiraConnect.siteUrl', 'your-team.atlassian.net')}
                autoFocus
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="url"
                returnKeyType="next"
                editable={editing}
                onSubmitEditing={() => emailRef.current?.focus()}
                style={groupFieldStyles.line}
              />
              <TextField
                inputRef={emailRef}
                value={draft.email}
                onChangeText={(value) => jiraSetup.edit('email', value)}
                placeholder={t('tasks.jiraConnect.email', 'Atlassian email')}
                autoCapitalize="none"
                autoCorrect={false}
                keyboardType="email-address"
                textContentType="emailAddress"
                returnKeyType="next"
                editable={editing}
                onSubmitEditing={() => tokenRef.current?.focus()}
                style={groupFieldStyles.line}
              />
              <TextField
                inputRef={tokenRef}
                value={draft.apiToken}
                onChangeText={(value) => jiraSetup.edit('apiToken', value)}
                placeholder={t('tasks.jiraConnect.apiToken', 'API token')}
                autoCapitalize="none"
                autoCorrect={false}
                secureTextEntry
                returnKeyType="done"
                editable={editing}
                onSubmitEditing={() => {
                  if (ready) {
                    void jiraSetup.submit()
                  }
                }}
                style={groupFieldStyles.line}
              />
            </View>
          </ListGroup>
          {view.stage === 'preparing' ? (
            <SettingsNote alert>
              {t('tasks.jiraConnect.verifyingDestination', 'Verifying the computer…')}
            </SettingsNote>
          ) : sending ? (
            <SettingsNote alert>
              {t('tasks.jiraConnect.connectingToJira', 'Connecting to Jira…')}
            </SettingsNote>
          ) : (
            <SettingsSection>
              <ListRow
                title={t('tasks.jiraConnect.createToken', 'Create an API token')}
                accent
                accessibilityRole="link"
                onPress={() =>
                  void openExternalLink(
                    'https://id.atlassian.com/manage-profile/security/api-tokens'
                  )
                }
              />
            </SettingsSection>
          )}
        </>
      ) : null}
      {view.kind === 'refused' ? (
        <>
          <SettingsNote error>
            {view.outcome.kind === 'nothing-sent'
              ? t('tasks.jiraConnect.nothingSent', 'Nothing was sent.')
              : view.destination?.executionHost.startsWith('runtime:')
                ? t('tasks.jiraConnect.tokenNotSent', 'The token wasn’t sent to the server.')
                : t('tasks.jiraConnect.setupDidNotStart', 'Jira setup didn’t start.')}
          </SettingsNote>
          <SettingsNote>{recoveryMessage(t, view.outcome.reason)}</SettingsNote>
          {view.outcome.reason !== 'jira_setup_update_needed' &&
          view.outcome.reason !== 'jira_setup_shell_unavailable' ? (
            <SettingsSection>
              <ListRow
                title={t('tasks.jiraConnect.reopenSetup', 'Reopen setup')}
                accent
                onPress={jiraSetup.open}
              />
            </SettingsSection>
          ) : null}
        </>
      ) : null}
      {view.kind === 'attempt' ? (
        <JiraSetupResult
          jiraSetup={jiraSetup}
          computer={view.attempt.destination.label}
          outcome={view.attempt.outcome}
        />
      ) : null}
    </BottomDrawer>
  )
}

function JiraSetupResult({
  jiraSetup,
  computer,
  outcome
}: {
  jiraSetup: DrawerModel['jiraSetup']
  computer: string
  outcome: 'unknown' | 'connected'
}) {
  const t = useMobileTranslation()
  const { status, warnBeforeStartingOver } = jiraSetup
  return (
    <>
      <SettingsNote alert>
        {outcome === 'connected'
          ? t('tasks.jiraConnect.connectedOn', 'Jira connected on {{computer}}.', { computer })
          : t(
              'tasks.jiraConnect.couldNotConfirm',
              'Orca couldn’t confirm whether Jira connected on {{computer}}.',
              { computer }
            )}
      </SettingsNote>
      {status === 'failed' ? (
        <SettingsNote error>
          {t(
            'tasks.jiraConnect.checkFailed',
            'Couldn’t check that computer. Reconnect to it and try again.'
          )}
        </SettingsNote>
      ) : status === 'present' ? (
        <SettingsNote alert>
          {t('tasks.jiraConnect.statusPresent', 'This computer has a saved Jira connection.')}
        </SettingsNote>
      ) : status === 'absent' ? (
        <SettingsNote alert>
          {t('tasks.jiraConnect.statusAbsent', 'This computer reports no saved Jira connection.')}
        </SettingsNote>
      ) : null}
      <SettingsSection>
        <View>
          <ListRow
            title={t('tasks.jiraConnect.checkConnectionStatus', 'Check connection status')}
            onPress={() => void jiraSetup.check()}
            busy={status === 'checking'}
            accent
          />
          {outcome === 'unknown' && !warnBeforeStartingOver ? (
            <ListRow
              title={t('tasks.jiraConnect.startNewSetup', 'Start new setup')}
              onPress={jiraSetup.startNew}
            />
          ) : null}
        </View>
      </SettingsSection>
      {outcome === 'unknown' && warnBeforeStartingOver ? (
        <>
          <SettingsNote alert>
            {t(
              'tasks.jiraConnect.startNewWarning',
              'The previous setup may still have saved the token. Starting again can replace that connection.'
            )}
          </SettingsNote>
          <SettingsSection>
            <ListRow
              title={t('tasks.jiraConnect.startNewSetup', 'Start new setup')}
              accent
              onPress={jiraSetup.startNew}
            />
          </SettingsSection>
        </>
      ) : null}
    </>
  )
}

function recoveryMessage(t: Translate, reason: string): string {
  switch (reason) {
    case 'jira_setup_update_needed':
      return t(
        'tasks.jiraConnect.serverNeedsUpdate',
        'This server needs an Orca update first. Connect Jira in Orca desktop instead.'
      )
    case 'jira_setup_shell_unavailable':
      return t(
        'tasks.jiraConnect.shellNeedsUpdate',
        'Update the Orca mobile app or connect Jira on your computer.'
      )
    case 'jira_setup_no_relay':
      return t(
        'components.jiraConnectPrompt.connectHint',
        'Add your Jira site in Orca desktop under Settings → Integrations, then check again.'
      )
    case 'runtime_environment_asleep':
      return t(
        'tasks.jiraConnect.serverAsleep',
        'Open a workspace on the selected server to wake it, then reopen setup.'
      )
    case 'runtime_environment_waking':
      return t(
        'tasks.jiraConnect.serverWaking',
        'The selected server is waking. Reopen setup when it’s ready.'
      )
    case 'jira_setup_expired':
      return t('tasks.jiraConnect.setupExpired', 'Verification expired. Reopen setup to try again.')
    case 'jira_setup_destination_changed':
      return t(
        'tasks.trackerAccount.destinationChanged',
        'The computer saving this account changed. Reopen setup to confirm the new destination.'
      )
    default:
      return t(
        'tasks.trackerAccount.destinationUnconfirmed',
        "Couldn't confirm which computer saves this account. Reconnect, then try again."
      )
  }
}
