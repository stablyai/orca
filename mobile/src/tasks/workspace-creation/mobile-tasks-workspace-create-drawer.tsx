import { branchRefLabel } from '#shared/git/refs/branch-ref-label'
import type { WorkspaceCreationSheetsModel } from './workspace-creation-sheets'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { View, Text } from 'react-native'
import { MobileWorkspaceNameInput } from '../../components/rename/MobileWorkspaceNameInput'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { workspaceAgentLabel } from '../../new-workspace/creation/workspace-agent-selection'
import { PickerModal } from '../../components/sheets/PickerModal'
import { AutoHeight, Presence } from '../../components/motion/AutoHeight'
import { describeLoadError } from '../../components/feedback/load-error-description'
import { MobileStateDetails } from '../../components/feedback/MobileStateView'
import { SettingsNote } from '../../settings/settings-screen-frame'
import { taskItemResultKey } from '../item-detail/github-task-identity'
import {
  LIST_LEADING_INSET,
  ListGroup,
  SectionHeader,
  ListRow
} from '../../components/list/ListGroup'
import { RouteOfflineBanner } from '../../components/host-connection/RouteOfflineBanner'
import { SheetHeader } from '../../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { TASK_SECONDARY_DRAWER_Z_INDEX } from '../task-list/mobile-tasks-options'
import { getRepoBadgeColor } from '../repositories/mobile-tasks-repository-presentation'
import { workspaceAgentIconId } from '../mobile-tasks-project-workspace-types'
import { newWorktreeFormStylesSheet } from '../../new-workspace/creation/forms/new-worktree-form-styles'
import { NewWorkspaceSshConnectionField } from '../../new-workspace/creation/forms/NewWorkspaceSshConnectionField'
import type { MobileColorScheme } from '../../theme/mobile-theme'

export function renderMobileTasksWorkspaceCreateDrawer(
  model: WorkspaceCreationSheetsModel,
  colorScheme: MobileColorScheme
) {
  const {
    connectWorkspaceSshRepo,
    createWorkspace,
    creatingKey,
    form,
    handleWorkspaceNameDraftChange,
    itemFailures,
    resolvedWorkspaceAgent,
    t,
    taskUiReady,
    updateForm,
    workspaceAgentDetectionPending,
    workspaceCreateCanPickRepo,
    workspaceCreateRequiresSshConnection,
    workspaceCreateSshGate,
    workspaceCreateTargetConnectionId,
    workspaceCreateTargetRepo
  } = model
  const { target } = form
  const styles = newWorktreeFormStylesSheet.resolve(colorScheme)
  const closeDrawer = () => updateForm({ target: null })
  const repositoryTitle = t('tasks.workspaceCreateDrawer.repository', 'Repository')
  const agentTitle = t('tasks.workspaceCreateDrawer.agent', 'Agent')
  const repositoryValue =
    workspaceCreateTargetRepo?.displayName ??
    t('tasks.workspaceCreateDrawer.selectRepository', 'Select a repository')
  const agentValue = workspaceCreateRequiresSshConnection
    ? t('tasks.workspaceCreateDrawer.connectFirst', 'Connect repository first')
    : workspaceAgentDetectionPending
      ? t('tasks.workspaceCreateDrawer.detectingAgents', 'Detecting agents...')
      : workspaceAgentLabel(t, resolvedWorkspaceAgent)
  const creating = target != null && creatingKey === target.item.key
  // Typed once it differs from the name last filled in for the user.
  const typedName = form.name !== form.lastAutoName
  const failure =
    target &&
    itemFailures.find(
      ({ action, key }) => action === 'create' && key === taskItemResultKey(target.item)
    )
  const failed = failure ? describeLoadError(failure.text, t) : null
  return (
    <BottomDrawer
      visible={target != null}
      dismissible={!creating && !typedName}
      onClose={closeDrawer}
      zIndex={TASK_SECONDARY_DRAWER_Z_INDEX}
    >
      {target ? (
        <View>
          <View style={styles.header}>
            <SheetHeader
              title={t('tasks.workspaceCreateDrawer.createWorkspace', 'Create workspace')}
              subtitle={target.item.title}
              leading={{
                label: t('common.cancel', 'Cancel'),
                symbol: 'close',
                onPress: closeDrawer
              }}
            />
          </View>
          <RouteOfflineBanner />

          <ListGroup separatorInset={LIST_LEADING_INSET}>
            <ListRow
              key="repository"
              title={repositoryTitle}
              value={repositoryValue}
              leading={
                workspaceCreateTargetRepo ? (
                  <View
                    style={[
                      styles.repoDot,
                      { backgroundColor: getRepoBadgeColor(workspaceCreateTargetRepo) }
                    ]}
                  />
                ) : null
              }
              picker={workspaceCreateCanPickRepo}
              onPress={
                workspaceCreateCanPickRepo ? () => updateForm({ showRepoPicker: true }) : undefined
              }
              accessibilityLabel={`${repositoryTitle}, ${repositoryValue}`}
            />
            <ListRow
              key="agent"
              title={agentTitle}
              value={agentValue}
              leading={
                <MobileAgentIcon agentId={workspaceAgentIconId(resolvedWorkspaceAgent)} size={20} />
              }
              picker
              disabled={workspaceCreateRequiresSshConnection}
              onPress={() => updateForm({ showAgentPicker: true })}
              accessibilityLabel={`${agentTitle}, ${agentValue}`}
            />
          </ListGroup>

          {workspaceCreateTargetConnectionId ? (
            <NewWorkspaceSshConnectionField
              repoName={
                workspaceCreateTargetRepo?.displayName ??
                t('tasks.workspaceCreateDrawer.remoteRepository', 'Remote repository')
              }
              sshGate={workspaceCreateSshGate}
              onConnect={() => void connectWorkspaceSshRepo()}
            />
          ) : null}

          <SectionHeader title={t('tasks.workspaceCreateDrawer.nameSection', 'Workspace name')} />
          <MobileWorkspaceNameInput
            value={form.name}
            onChangeText={handleWorkspaceNameDraftChange}
            shouldAutoFocus={target !== null}
          />

          {workspaceCreateTargetRepo?.kind !== 'folder' ? (
            <>
              <SectionHeader
                title={t('tasks.workspaceCreateDrawer.advanced', 'Advanced')}
                expanded={form.showAdvanced}
                onToggle={() => updateForm(({ showAdvanced }) => ({ showAdvanced: !showAdvanced }))}
              />
              <AutoHeight>
                {form.showAdvanced ? (
                  <ListGroup>
                    <ListRow
                      key="startFrom"
                      title={t('tasks.workspaceCreateDrawer.startFrom', 'Start from')}
                      value={
                        (form.baseBranch ? branchRefLabel(form.baseBranch.refName) : null) ??
                        t('tasks.workspaceCreateDrawer.defaultBranch', 'Default branch')
                      }
                      picker
                      onPress={() => {
                        updateForm({
                          baseBranchQuery: form.baseBranch
                            ? branchRefLabel(form.baseBranch.refName)
                            : '',
                          showBaseBranchPicker: true
                        })
                      }}
                    />
                  </ListGroup>
                ) : null}
              </AutoHeight>
            </>
          ) : null}

          {workspaceCreateTargetRepo ? null : (
            <Text style={styles.error}>
              {target.item.provider === 'linear'
                ? t(
                    'tasks.workspaceCreateDrawer.addRepository',
                    'Add a Git repository before creating a Linear workspace.'
                  )
                : t('tasks.workspaceCreateDrawer.repositoryNotFound', 'Repository not found.')}
            </Text>
          )}

          <Presence>
            {failed ? (
              <>
                <SettingsNote error>{failed.message}</SettingsNote>
                {failed.details ? <MobileStateDetails details={failed.details} /> : null}
              </>
            ) : null}
          </Presence>

          <View style={styles.footer}>
            <SheetPrimaryButton
              label={
                workspaceAgentDetectionPending
                  ? t('tasks.workspaceCreateDrawer.detectingAgents', 'Detecting agents...')
                  : workspaceCreateRequiresSshConnection
                    ? t('tasks.workspaceCreateDrawer.connectRepositoryAction', 'Connect repository')
                    : t('tasks.workspaceCreateDrawer.createWorkspace', 'Create workspace')
              }
              busy={creating}
              disabled={
                !taskUiReady ||
                !workspaceCreateTargetRepo ||
                workspaceCreateRequiresSshConnection ||
                workspaceAgentDetectionPending
              }
              onPress={() => {
                void createWorkspace({
                  item: target.item,
                  repoIdOverride: target.repoIdOverride,
                  agentOverride: resolvedWorkspaceAgent,
                  workspaceNameOverride: form.name.trim(),
                  baseBranchOverride: form.baseBranch?.refName,
                  branchNameOverride:
                    form.branchNameOverride && form.name.trim() === form.branchAutoName
                      ? form.branchNameOverride
                      : undefined
                })
              }}
            />
          </View>
        </View>
      ) : null}
    </BottomDrawer>
  )
}

export function renderMobileTasksWorkspaceCreateRepoPicker(model: WorkspaceCreationSheetsModel) {
  const {
    changeWorkspaceRepo,
    form,
    t,
    updateForm,
    workspaceCreateTargetRepo,
    workspaceRepoOptions
  } = model
  return (
    <PickerModal
      visible={form.target != null && form.showRepoPicker}
      title={t('tasks.workspaceCreateDrawer.repository', 'Repository')}
      options={workspaceRepoOptions}
      selected={workspaceCreateTargetRepo?.id ?? ''}
      onSelect={changeWorkspaceRepo}
      onClose={() => updateForm({ showRepoPicker: false })}
      zIndex={TASK_SECONDARY_DRAWER_Z_INDEX + 1}
    />
  )
}

export function renderMobileTasksWorkspaceAgentPicker(model: WorkspaceCreationSheetsModel) {
  const { form, resolvedWorkspaceAgent, t, updateForm, workspaceAgentOptions } = model
  return (
    <PickerModal
      visible={form.target != null && form.showAgentPicker}
      title={t('tasks.workspaceCreateDrawer.agent', 'Agent')}
      options={workspaceAgentOptions}
      selected={resolvedWorkspaceAgent}
      onSelect={(agent) => {
        updateForm({ agentOverridden: true, agent, showAgentPicker: false })
      }}
      onClose={() => updateForm({ showAgentPicker: false })}
      zIndex={TASK_SECONDARY_DRAWER_Z_INDEX + 1}
    />
  )
}
