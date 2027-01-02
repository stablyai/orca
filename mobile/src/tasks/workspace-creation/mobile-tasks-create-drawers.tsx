import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { WorkspaceCreationSheetsModel } from './workspace-creation-sheets'
import { useRef, useState } from 'react'
import { View, type TextInputInstance } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { groupFieldStylesSheet } from '../../components/composer-input/composer-input-styles'
import { MessageBox } from '../../components/composer-input/MessageBox'
import { TextField } from '../../components/composer-input/TextField'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import { MobileStateView } from '../../components/feedback/MobileStateView'
import { WaitSpinner } from '../../components/feedback/WaitSpinner'
import { RouteOfflineBanner } from '../../components/host-connection/RouteOfflineBanner'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { SettingsNote, SettingsSection } from '../../settings/settings-screen-frame'
import { PickerModal } from '../../components/sheets/PickerModal'
import { openExternalLink } from '../../platform/external-links/external-link'
import { stylesSheet } from '../mobile-tasks-legacy-styles'
import { getRepoBadgeColor } from '../repositories/mobile-tasks-repository-presentation'
import { PROVIDER_LABELS } from '../task-list/mobile-task-view-options'
import type { IssueSourcePreference } from '../mobile-tasks-provider-detail-types'
import {
  gitHubOriginSource,
  hasGitHubIssueSourceChoice,
  issueSourceSlug
} from '../item-detail/mobile-tasks-reviewer-linear'
import { TASK_SECONDARY_DRAWER_Z_INDEX } from '../task-list/mobile-tasks-options'
import { useThemedStyles } from '../../theme/themed-styles'
import { useCreateRepoGitHubSources } from './create-repo-github-sources'

const FILE_IN_CHOICES: Exclude<IssueSourcePreference, 'auto'>[] = ['upstream', 'origin']

export function renderMobileTasksCreateDrawer(model: ConnectionPresentationModel) {
  return <MobileTasksCreateDrawer model={model} />
}

// New issue, drawn like New bot: Cancel · New issue · Create, then the fields and pickers as one group.
function MobileTasksCreateDrawer({ model }: { model: ConnectionPresentationModel }) {
  const groupFieldStyles = useThemedStyles(groupFieldStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const {
    client,
    createBody,
    createDraftLoadFailed,
    createDraftPending,
    createNotice,
    createRepoId,
    createTask,
    createTitle,
    createSource,
    createSources,
    createTargetOptions,
    createTeamId,
    creatingTask,
    githubRepoSources,
    keepCreateRepoId,
    keepCreateTeamId,
    loadTasks,
    retryCreateDraftLoad,
    selectedCreateGitHubSources,
    selectedCreateIssuePreference,
    selectedCreateRepo,
    selectedCreateTarget,
    selectedCreateTargetLabel,
    selectedHostedRepos,
    setCreateBody,
    setCreateDraftSource,
    setCreateNotice,
    setCreateSource,
    setCreateTitle,
    setGitHubIssueSourcePreference,
    setShowCreateTargetPicker,
    setShowCreateTask,
    showCreateTask,
    taskUiReady
  } = model
  const t = useMobileTranslation()
  const [pickingFileIn, setPickingFileIn] = useState(false)
  const [pickingSource, setPickingSource] = useState(false)
  const bodyRef = useRef<TextInputInstance>(null)
  const repoProvider = createSource === 'github' || createSource === 'gitlab'
  const sourceGone = !model.connectedSources.includes(createSource)
  const chosenRepoGone = repoProvider && !selectedCreateRepo && createTargetOptions.length > 0
  const visible = showCreateTask
  // An outage can outlast the wait for its answer, so then the sheet can be left.
  const stuck = creatingTask && taskUiReady
  const effectiveCreateGitHubSources = useCreateRepoGitHubSources({
    visible,
    client,
    createSource,
    selectedCreateRepo,
    selectedCreateGitHubSources,
    selectedHostedRepos,
    githubRepoSources
  })
  const sources =
    createSource === 'github' &&
    selectedCreateRepo &&
    hasGitHubIssueSourceChoice(effectiveCreateGitHubSources)
      ? effectiveCreateGitHubSources
      : null
  const fileInSlug = (preference: 'upstream' | 'origin') =>
    issueSourceSlug(
      t,
      preference === 'origin' ? gitHubOriginSource(sources) : sources?.upstreamCandidate
    )
  const keepTarget = () => {
    keepCreateRepoId(createRepoId)
    keepCreateTeamId(createTeamId)
  }
  const type = (set: typeof setCreateTitle, text: string) => {
    set(text, createSource)
    setCreateSource(createSource)
    keepTarget()
  }
  const close = () => {
    setShowCreateTargetPicker(false)
    setShowCreateTask(false)
    // The issue may have been created since the list was read.
    if (createNotice?.unconfirmed) {
      void loadTasks({ silent: true, keepPages: true })
    }
    setCreateNotice(null)
  }
  // The picker only opens from the open sheet; a sheet that closed another way must not bring it back.
  if (
    (!visible || createDraftPending || createDraftLoadFailed) &&
    (pickingFileIn || pickingSource)
  ) {
    setPickingFileIn(false)
    setPickingSource(false)
  } else if (sources === null && pickingFileIn) {
    setPickingFileIn(false)
  }
  return (
    <>
      <BottomDrawer visible={visible} dismissible={!stuck} onClose={close}>
        <SheetHeader
          title={t('tasks.tasksCreateDrawers.newIssue', 'New issue')}
          leading={{
            label: t('common.cancel', 'Cancel'),
            onPress: close,
            disabled: stuck
          }}
          trailing={{
            label: t('tasks.tasksCreateDrawers.create', 'Create'),
            onPress: () => {
              // Creating it clears the kept text, and the next issue starts with the same repository or team.
              keepTarget()
              void createTask()
            },
            disabled:
              createDraftPending ||
              createDraftLoadFailed ||
              !taskUiReady ||
              !createTitle.trim() ||
              chosenRepoGone ||
              sourceGone,
            busy: creatingTask
          }}
        />
        <RouteOfflineBanner />
        {createNotice ? <SettingsNote error>{createNotice.text}</SettingsNote> : null}
        {createDraftPending ? (
          <WaitSpinner style={styles.drawerLoadingRow} />
        ) : createDraftLoadFailed ? (
          <MobileStateView
            title={t('tasks.tasksCreateDrawers.draftLoadFailed', 'Couldn’t load your draft')}
            action={{ label: t('common.retry', 'Retry'), onPress: retryCreateDraftLoad }}
          />
        ) : (
          <ListGroup style={groupFieldStyles.underHeader}>
            <MessageBox
              key="title"
              value={createTitle}
              // A title is one line that wraps; Return moves on to the description.
              onChangeText={(next) => type(setCreateTitle, next.replace(/\n/g, ' '))}
              placeholder={t('tasks.tasksCreateDrawers.title', 'Title')}
              lines={TITLE_LINES}
              autoFocus
              autoCapitalize="sentences"
              returnKeyType="next"
              submitBehavior="submit"
              blurOnSubmit
              onSubmitEditing={() => bodyRef.current?.focus()}
              style={groupFieldStyles.lines}
            />
            <MessageBox
              key="description"
              inputRef={bodyRef}
              value={createBody}
              onChangeText={(next) => type(setCreateBody, next)}
              placeholder={t('tasks.tasksCreateDrawers.description', 'Description')}
              style={groupFieldStyles.lines}
            />
            {createSources.length > (sourceGone ? 0 : 1) ? (
              <ListRow
                key="source"
                title={t('tasks.tasksCreateDrawers.source', 'Create in')}
                value={
                  sourceGone
                    ? t('tasks.pickerProjection.selectTarget', 'Select target')
                    : PROVIDER_LABELS[createSource]
                }
                picker
                disabled={!taskUiReady || creatingTask}
                onPress={() => setPickingSource(true)}
              />
            ) : null}
            {sourceGone ? null : (
              <ListRow
                key="target"
                title={
                  repoProvider
                    ? t('tasks.tasksCreateDrawers.repository', 'Repository')
                    : t('tasks.tasksCreateDrawers.team', 'Team')
                }
                value={selectedCreateTargetLabel}
                valueIcon={
                  repoProvider && selectedCreateTarget && 'badgeColor' in selectedCreateTarget ? (
                    <View
                      style={[
                        styles.pickerRepoDot,
                        { backgroundColor: getRepoBadgeColor(selectedCreateTarget) }
                      ]}
                    />
                  ) : undefined
                }
                picker
                disabled={!taskUiReady}
                onPress={() => setShowCreateTargetPicker(true)}
              />
            )}
            {sources && !sourceGone ? (
              <ListRow
                key="file-in"
                title={t('tasks.tasksCreateDrawers.fileInRow', 'File in')}
                value={fileInSlug(selectedCreateIssuePreference)}
                picker
                disabled={!taskUiReady}
                onPress={() => setPickingFileIn(true)}
              />
            ) : null}
          </ListGroup>
        )}
      </BottomDrawer>
      <PickerModal
        visible={visible && pickingSource && !creatingTask}
        title={t('tasks.tasksCreateDrawers.source', 'Create in')}
        options={createSources.map((source) => ({ value: source, label: PROVIDER_LABELS[source] }))}
        selected={createSource}
        onSelect={(source) => {
          setCreateSource(source)
          setCreateDraftSource(source)
        }}
        onClose={() => setPickingSource(false)}
      />
      <PickerModal
        // Its pick is saved on the computer at once.
        visible={visible && taskUiReady && sources !== null && pickingFileIn}
        title={t('tasks.tasksCreateDrawers.fileInRow', 'File in')}
        options={FILE_IN_CHOICES.map((preference) => ({
          value: preference,
          label: fileInSlug(preference),
          subtitle:
            preference === 'upstream'
              ? t('tasks.tasksCreateDrawers.upstream', 'Upstream')
              : t('tasks.tasksCreateDrawers.origin', 'Origin')
        }))}
        selected={selectedCreateIssuePreference}
        onSelect={(preference) => {
          if (selectedCreateRepo) {
            void setGitHubIssueSourcePreference(selectedCreateRepo, preference)
          }
        }}
        onClose={() => setPickingFileIn(false)}
      />
    </>
  )
}

const TITLE_LINES = { min: 1, max: 3 }

export function renderMobileTasksCreateTargetPicker(model: ConnectionPresentationModel) {
  const {
    createSource,
    createTargetOptions,
    createTeamsRead,
    keepCreateRepoId,
    keepCreateTeamId,
    retryCreateTeams,
    selectedCreateTarget,
    setShowCreateTargetPicker,
    showCreateTargetPicker,
    showCreateTask,
    t
  } = model
  const missingTeams = createSource === 'linear' && createTargetOptions.length === 0
  return (
    <PickerModal
      visible={showCreateTask && showCreateTargetPicker}
      title={
        createSource === 'linear'
          ? t('tasks.tasksCreateDrawers.linearTeam', 'Linear Team')
          : t('tasks.tasksCreateDrawers.repository', 'Repository')
      }
      options={createTargetOptions}
      loading={missingTeams && createTeamsRead === 'loading'}
      error={
        !missingTeams
          ? null
          : createTeamsRead === 'failed'
            ? t('tasks.tasksCreateDrawers.linearTeamsFailed', "Couldn't load Linear teams.")
            : t(
                'tasks.tasksCreateDrawers.linearTeamsEmpty',
                'No Linear teams found. Check the Linear connection on your computer.'
              )
      }
      onRetry={retryCreateTeams}
      selected={selectedCreateTarget?.id ?? ''}
      onSelect={(value) => {
        if (createSource === 'github' || createSource === 'gitlab') {
          keepCreateRepoId(value)
        } else {
          keepCreateTeamId(value)
        }
      }}
      onClose={() => setShowCreateTargetPicker(false)}
    />
  )
}

export function renderMobileTasksLinearConnectDrawer(model: ConnectionPresentationModel) {
  const {
    connectLinearAccount,
    groupFieldStyles,
    linearAccountBindingRef,
    linearApiKeyDraft,
    linearConnectError,
    linearConnectState,
    setLinearApiKeyDraft,
    setLinearConnectError,
    setLinearConnectState,
    setShowLinearConnect,
    showLinearConnect,
    t,
    taskUiReady
  } = model
  const connecting = linearConnectState === 'connecting'
  const dirty = linearApiKeyDraft.trim() !== ''
  const close = () => {
    if (!connecting) {
      linearAccountBindingRef.current = null
      setLinearApiKeyDraft('')
      setLinearConnectState('idle')
      setLinearConnectError('')
      setShowLinearConnect(false)
    }
  }
  return (
    <BottomDrawer visible={showLinearConnect} dismissible={!connecting && !dirty} onClose={close}>
      <SheetHeader
        title={t('tasks.tasksCreateDrawers.connectLinear', 'Connect Linear')}
        leading={{
          label: t('common.cancel', 'Cancel'),
          onPress: close,
          disabled: connecting
        }}
        trailing={{
          label: t('tasks.tasksCreateDrawers.connect', 'Connect'),
          onPress: () => void connectLinearAccount(),
          disabled: !taskUiReady || !linearApiKeyDraft.trim(),
          busy: connecting
        }}
      />
      <RouteOfflineBanner />
      <TextField
        value={linearApiKeyDraft}
        onChangeText={(next) => {
          setLinearApiKeyDraft(next)
          if (linearConnectState === 'error') {
            setLinearConnectState('idle')
            setLinearConnectError('')
          }
        }}
        placeholder={t('tasks.tasksCreateDrawers.personalApiKey', 'Personal API key')}
        autoFocus
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry
        editable={!connecting}
        onSubmitEditing={() => void connectLinearAccount()}
        style={groupFieldStyles.underHeader}
      />
      {linearConnectState === 'error' && linearConnectError ? (
        <SettingsNote error>{linearConnectError}</SettingsNote>
      ) : (
        <SettingsNote>
          {t(
            'tasks.tasksCreateDrawers.tasksComputerKeyHint',
            'Your key is stored on the computer Orca uses for Tasks.'
          )}
        </SettingsNote>
      )}
      <SettingsSection>
        <ListRow
          title={t('tasks.tasksCreateDrawers.linearSettingsLink', 'Open Linear settings')}
          accent
          accessibilityRole="link"
          onPress={() => void openExternalLink('https://linear.app/settings/account/security')}
        />
      </SettingsSection>
    </BottomDrawer>
  )
}

export function renderMobileTasksWorkspaceCreateTargetPicker(model: WorkspaceCreationSheetsModel) {
  const {
    openWorkspaceCreate,
    repoPickerHandoff,
    t,
    taskUiReady,
    workspaceRepoOptions,
    workspaceRepoPickerItem,
    workspaceRepos
  } = model
  return (
    <PickerModal
      visible={taskUiReady && workspaceRepoPickerItem != null}
      title={t('tasks.tasksCreateDrawers.createWorkspaceIn', 'Create Workspace In')}
      options={workspaceRepoOptions}
      selected={workspaceRepos[0]?.id ?? ''}
      onSelect={(repoId) => {
        if (workspaceRepoPickerItem) {
          const item = workspaceRepoPickerItem
          repoPickerHandoff.closeThen(() => openWorkspaceCreate(item, repoId))
        }
      }}
      {...repoPickerHandoff.drawerProps}
      zIndex={TASK_SECONDARY_DRAWER_Z_INDEX}
    />
  )
}
