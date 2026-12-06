import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { useRef, useState } from 'react'
import type { TextInputInstance } from 'react-native'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { View } from '../../ui/primitives'
import { Sheet } from '../../ui/components/Sheet'
import { SheetHeader } from '../../ui/components/sheet-header'
import { SheetForm } from '../../ui/components/sheet-form'
import { TextArea, TextField } from '../../ui/components/TextField'
import { Button } from '../../ui/components/Button'
import { PickerModal } from '../../components/sheets/PickerModal'
import { openExternalLink } from '../../platform/external-links/external-link'
import { SheetSelectField } from '../item-detail/mobile-tasks-detail-parts'
import { getRepoBadgeColor } from '../repositories/mobile-tasks-repository-presentation'
import type { RepoSummary, LinearTeam } from '../mobile-tasks-provider-detail-types'
import {
  hasGitHubIssueSourceChoice,
  issueSourceSlug
} from '../item-detail/mobile-tasks-reviewer-linear'
import { TASK_SECONDARY_DRAWER_Z_INDEX } from '../task-list/mobile-tasks-options'

export function renderMobileTasksCreateDrawer(model: ConnectionPresentationModel) {
  return <MobileTasksCreateDrawer model={model} />
}

// New issue, drawn like New bot: Cancel · New issue · Create, then the fields and pickers as one group.
function MobileTasksCreateDrawer({ model }: { model: ConnectionPresentationModel }) {
  const {
    createBody,
    createTask,
    createTitle,
    creatingTask,
    provider,
    selectedCreateGitHubSources,
    selectedCreateIssuePreference,
    selectedCreateRepo,
    selectedCreateTarget,
    selectedCreateTargetLabel,
    setCreateBody,
    setCreateTitle,
    setGitHubIssueSourcePreference,
    setShowCreateTargetPicker,
    setShowCreateTask,
    showCreateTask,
    taskUiReady
  } = model
  const t = useMobileTranslation()
  const [pickingFileIn, setPickingFileIn] = useState(false)
  const bodyRef = useRef<TextInputInstance>(null)
  const repoProvider = provider === 'github' || provider === 'gitlab'
  const sources =
    provider === 'github' &&
    selectedCreateRepo &&
    hasGitHubIssueSourceChoice(selectedCreateGitHubSources)
      ? selectedCreateGitHubSources
      : null
  const fileInSlug = (preference: 'upstream' | 'origin') =>
    issueSourceSlug(t, preference === 'origin' ? sources?.prs : sources?.upstreamCandidate)
  const close = () => {
    setShowCreateTargetPicker(false)
    setShowCreateTask(false)
  }
  const visible = taskUiReady && showCreateTask
  // The picker only opens from the open sheet; a sheet that closed another way must not bring it back.
  if (!visible && pickingFileIn) {
    setPickingFileIn(false)
  }
  return (
    <>
      <BottomDrawer visible={visible} dismissible={!creatingTask} onClose={close}>
        {/* BottomDrawer still pads its content 16; Paper content carries its own 16, so it steps back out. */}
        <View className="-mx-4">
          <SheetHeader
            kind="form"
            title={t('tasks.tasksCreateDrawers.newIssue', 'New issue')}
            cancel={{
              label: t('common.cancel', 'Cancel'),
              onPress: close,
              disabled: creatingTask
            }}
            confirm={{
              label: t('tasks.tasksCreateDrawers.create', 'Create'),
              onPress: () => void createTask(),
              disabled: !taskUiReady || !createTitle.trim() || creatingTask
            }}
          />
          <SheetForm>
            <TextArea
              label={t('tasks.tasksCreateDrawers.title', 'Title')}
              value={createTitle}
              // A title is one line that wraps; Return moves on to the description.
              onChangeText={(next) => setCreateTitle(next.replace(/\n/g, ' '))}
              autoFocus
              autoCapitalize="sentences"
              returnKeyType="next"
              submitBehavior="submit"
              onSubmitEditing={() => bodyRef.current?.focus()}
            />
            <TextArea
              label={t('tasks.tasksCreateDrawers.description', 'Description')}
              inputRef={bodyRef}
              value={createBody}
              onChangeText={setCreateBody}
            />
            <SheetSelectField
              label={
                repoProvider
                  ? t('tasks.tasksCreateDrawers.repository', 'Repository')
                  : t('tasks.tasksCreateDrawers.team', 'Team')
              }
              value={selectedCreateTargetLabel}
              leading={
                repoProvider && selectedCreateTarget && 'badgeColor' in selectedCreateTarget ? (
                  // The repo's own badge colour.
                  <View
                    className="size-2 rounded-full"
                    style={{ backgroundColor: getRepoBadgeColor(selectedCreateTarget) }}
                  />
                ) : undefined
              }
              disabled={!taskUiReady}
              onPress={() => setShowCreateTargetPicker(true)}
            />
            {sources ? (
              <SheetSelectField
                label={t('tasks.tasksCreateDrawers.fileInRow', 'File in')}
                value={fileInSlug(selectedCreateIssuePreference)}
                onPress={() => setPickingFileIn(true)}
              />
            ) : null}
          </SheetForm>
        </View>
      </BottomDrawer>
      <PickerModal
        visible={visible && sources !== null && pickingFileIn}
        title={t('tasks.tasksCreateDrawers.fileInRow', 'File in')}
        options={(['upstream', 'origin'] as const).map((preference) => ({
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

export function renderMobileTasksCreateTargetPicker(model: ConnectionPresentationModel) {
  const {
    createTargetOptions,
    provider,
    selectedCreateTarget,
    setCreateRepoId,
    setCreateTeamId,
    setShowCreateTargetPicker,
    showCreateTargetPicker,
    showCreateTask,
    t,
    taskUiReady
  } = model
  return (
    <PickerModal
      visible={taskUiReady && showCreateTask && showCreateTargetPicker}
      title={
        provider === 'linear'
          ? t('tasks.tasksCreateDrawers.linearTeam', 'Linear Team')
          : t('tasks.tasksCreateDrawers.repository', 'Repository')
      }
      options={createTargetOptions}
      selected={
        provider === 'github' || provider === 'gitlab'
          ? ((selectedCreateTarget as RepoSummary | null)?.id ?? '')
          : ((selectedCreateTarget as LinearTeam | null)?.id ?? '')
      }
      onSelect={(value) => {
        if (provider === 'github' || provider === 'gitlab') {
          setCreateRepoId(value)
        } else {
          setCreateTeamId(value)
        }
      }}
      onClose={() => setShowCreateTargetPicker(false)}
    />
  )
}

export function renderMobileTasksLinearConnectDrawer(model: ConnectionPresentationModel) {
  const {
    connectLinearAccount,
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
  const close = () => {
    if (!connecting) {
      linearAccountBindingRef.current = null
      setLinearApiKeyDraft('')
      setLinearConnectState('idle')
      setLinearConnectError('')
      setShowLinearConnect(false)
    }
  }
  const keyError =
    linearConnectState === 'error' && linearConnectError ? linearConnectError : undefined
  return (
    <Sheet
      visible={taskUiReady && showLinearConnect}
      detent="large"
      dismissible={!connecting}
      onClose={close}
      header={
        <SheetHeader
          kind="form"
          title={t('tasks.tasksCreateDrawers.connectLinear', 'Connect Linear')}
          cancel={{
            label: t('common.cancel', 'Cancel'),
            onPress: close,
            disabled: connecting
          }}
          confirm={{
            label: t('tasks.tasksCreateDrawers.connect', 'Connect'),
            onPress: () => void connectLinearAccount(),
            disabled: !linearApiKeyDraft.trim() || connecting
          }}
        />
      }
    >
      <SheetForm>
        <TextField
          label={t('tasks.tasksCreateDrawers.personalApiKey', 'Personal API key')}
          value={linearApiKeyDraft}
          onChangeText={(next) => {
            setLinearApiKeyDraft(next)
            if (linearConnectState === 'error') {
              setLinearConnectState('idle')
              setLinearConnectError('')
            }
          }}
          error={keyError}
          helper={t(
            'tasks.tasksCreateDrawers.keySecurityHint',
            'Your key is encrypted via the host OS keychain and stored locally.'
          )}
          autoFocus
          autoCapitalize="none"
          autoCorrect={false}
          secureTextEntry
          disabled={connecting}
          onSubmitEditing={() => void connectLinearAccount()}
        />
        <View className="items-start">
          <Button
            variant="tertiary"
            size="sm"
            label={t('tasks.tasksCreateDrawers.linearSettingsLink', 'Open Linear settings')}
            onPress={() => void openExternalLink('https://linear.app/settings/account/security')}
          />
        </View>
      </SheetForm>
    </Sheet>
  )
}

export function renderMobileTasksWorkspaceCreateTargetPicker(model: ConnectionPresentationModel) {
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
