import { branchRefLabel } from '../../../../src/shared/git/refs/branch-ref-label'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { Button } from '../../ui/components/Button'
import { SheetHeader } from '../../ui/components/sheet-header'
import { SheetField, SheetForm } from '../../ui/components/sheet-form'
import { DisclosureHeader, SheetSelectField } from '../item-detail/mobile-tasks-detail-parts'
import { MobileWorkspaceNameInput } from '../../components/rename/MobileWorkspaceNameInput'
import { MobileAgentIcon } from '../../components/icons/MobileAgentIcon'
import { workspaceAgentLabel } from '../../new-workspace/creation/workspace-agent-selection'
import { PickerModal } from '../../components/sheets/PickerModal'
import { AutoHeight } from '../../components/motion/AutoHeight'
import { TASK_SECONDARY_DRAWER_Z_INDEX } from '../task-list/mobile-tasks-options'
import { getRepoBadgeColor } from '../repositories/mobile-tasks-repository-presentation'
import { workspaceAgentIconId } from '../mobile-tasks-project-workspace-types'
import { NewWorkspaceSshConnectionField } from '../../new-workspace/creation/forms/NewWorkspaceSshConnectionField'

export function renderMobileTasksWorkspaceCreateDrawer(model: ConnectionPresentationModel) {
  const {
    connectWorkspaceSshRepo,
    createWorkspace,
    creatingKey,
    handleWorkspaceNameDraftChange,
    resolvedWorkspaceAgent,
    setShowWorkspaceAdvanced,
    setShowWorkspaceAgentPicker,
    setShowWorkspaceBaseBranchPicker,
    setShowWorkspaceCreateRepoPicker,
    setWorkspaceBaseBranchQuery,
    setWorkspaceCreateDraft,
    showWorkspaceAdvanced,
    t,
    taskUiReady,
    workspaceAgentDetectionPending,
    workspaceBaseBranch,
    workspaceBranchAutoName,
    workspaceBranchNameOverride,
    workspaceCreateCanPickRepo,
    workspaceCreateDraft,
    workspaceCreateRequiresSshConnection,
    workspaceCreateSshGate,
    workspaceCreateTargetConnectionId,
    workspaceCreateTargetRepo,
    workspaceNameDraft
  } = model
  const closeDrawer = () => setWorkspaceCreateDraft(null)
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
  const creating = workspaceCreateDraft != null && creatingKey === workspaceCreateDraft.item.key
  return (
    <BottomDrawer
      visible={taskUiReady && workspaceCreateDraft != null}
      onClose={closeDrawer}
      zIndex={TASK_SECONDARY_DRAWER_Z_INDEX}
    >
      {/* BottomDrawer still pads its content 16; Paper content carries its own 16, so it steps back out. */}
      <View className="-mx-4">
        {workspaceCreateDraft ? (
          <View>
            <SheetHeader
              kind="form"
              title={t('tasks.workspaceCreateDrawer.createWorkspace', 'Create workspace')}
              cancel={{ label: t('common.cancel', 'Cancel'), onPress: closeDrawer }}
            />
            <Text variant="footnote" tone="muted" numberOfLines={2} className="px-4 text-center">
              {workspaceCreateDraft.item.title}
            </Text>

            <SheetForm>
              <SheetSelectField
                label={repositoryTitle}
                value={repositoryValue}
                leading={
                  workspaceCreateTargetRepo ? (
                    // The repo's own badge colour.
                    <View
                      className="size-2 rounded-full"
                      style={{ backgroundColor: getRepoBadgeColor(workspaceCreateTargetRepo) }}
                    />
                  ) : undefined
                }
                disabled={!workspaceCreateCanPickRepo}
                onPress={() => setShowWorkspaceCreateRepoPicker(true)}
              />
              <SheetSelectField
                label={agentTitle}
                value={agentValue}
                leading={
                  <MobileAgentIcon
                    agentId={workspaceAgentIconId(resolvedWorkspaceAgent)}
                    size={20}
                  />
                }
                disabled={workspaceCreateRequiresSshConnection}
                onPress={() => setShowWorkspaceAgentPicker(true)}
              />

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

              <SheetField label={t('tasks.workspaceCreateDrawer.nameSection', 'Workspace name')}>
                <MobileWorkspaceNameInput
                  value={workspaceNameDraft}
                  onChangeText={handleWorkspaceNameDraftChange}
                  shouldAutoFocus={taskUiReady && workspaceCreateDraft !== null}
                />
              </SheetField>

              <View>
                <DisclosureHeader
                  title={t('tasks.workspaceCreateDrawer.advanced', 'Advanced')}
                  expanded={showWorkspaceAdvanced}
                  onToggle={() => setShowWorkspaceAdvanced((current) => !current)}
                />
                <AutoHeight>
                  {showWorkspaceAdvanced ? (
                    <SheetSelectField
                      label={t('tasks.workspaceCreateDrawer.startFrom', 'Start from')}
                      value={
                        (workspaceBaseBranch
                          ? branchRefLabel(workspaceBaseBranch.refName)
                          : null) ??
                        t('tasks.workspaceCreateDrawer.defaultBranch', 'Default branch')
                      }
                      onPress={() => {
                        setWorkspaceBaseBranchQuery(
                          workspaceBaseBranch ? branchRefLabel(workspaceBaseBranch.refName) : ''
                        )
                        setShowWorkspaceBaseBranchPicker(true)
                      }}
                    />
                  ) : null}
                </AutoHeight>
              </View>

              {workspaceCreateTargetRepo ? null : (
                <Text variant="footnote" tone="danger">
                  {workspaceCreateDraft.item.provider === 'linear'
                    ? t(
                        'tasks.workspaceCreateDrawer.addRepository',
                        'Add a Git repository before creating a Linear workspace.'
                      )
                    : t('tasks.workspaceCreateDrawer.repositoryNotFound', 'Repository not found.')}
                </Text>
              )}

              <Button
                size="lg"
                label={
                  workspaceAgentDetectionPending
                    ? t('tasks.workspaceCreateDrawer.detectingAgents', 'Detecting agents...')
                    : workspaceCreateRequiresSshConnection
                      ? t(
                          'tasks.workspaceCreateDrawer.connectRepositoryAction',
                          'Connect repository'
                        )
                      : t('tasks.workspaceCreateDrawer.createWorkspace', 'Create workspace')
                }
                loading={creating}
                disabled={
                  !workspaceCreateTargetRepo ||
                  workspaceCreateRequiresSshConnection ||
                  workspaceAgentDetectionPending
                }
                onPress={() => {
                  void createWorkspace(
                    workspaceCreateDraft.item,
                    workspaceCreateDraft.repoIdOverride,
                    undefined,
                    resolvedWorkspaceAgent,
                    workspaceNameDraft.trim(),
                    undefined,
                    workspaceBaseBranch?.refName,
                    workspaceBranchNameOverride &&
                      workspaceNameDraft.trim() === workspaceBranchAutoName
                      ? workspaceBranchNameOverride
                      : undefined,
                    undefined
                  )
                }}
              />
            </SheetForm>
          </View>
        ) : null}
      </View>
    </BottomDrawer>
  )
}

export function renderMobileTasksWorkspaceCreateRepoPicker(model: ConnectionPresentationModel) {
  const {
    setShowWorkspaceCreateRepoPicker,
    setWorkspaceCreateDraft,
    showWorkspaceCreateRepoPicker,
    t,
    taskUiReady,
    workspaceCreateDraft,
    workspaceCreateTargetRepo,
    workspaceRepoOptions
  } = model
  return (
    <PickerModal
      visible={taskUiReady && workspaceCreateDraft != null && showWorkspaceCreateRepoPicker}
      title={t('tasks.workspaceCreateDrawer.repository', 'Repository')}
      options={workspaceRepoOptions}
      selected={workspaceCreateTargetRepo?.id ?? ''}
      onSelect={(repoId) => {
        setWorkspaceCreateDraft((current) =>
          current ? { ...current, repoIdOverride: repoId } : current
        )
        setShowWorkspaceCreateRepoPicker(false)
      }}
      onClose={() => setShowWorkspaceCreateRepoPicker(false)}
      zIndex={TASK_SECONDARY_DRAWER_Z_INDEX + 1}
    />
  )
}

export function renderMobileTasksWorkspaceAgentPicker(model: ConnectionPresentationModel) {
  const {
    resolvedWorkspaceAgent,
    setShowWorkspaceAgentPicker,
    setWorkspaceAgent,
    setWorkspaceAgentOverridden,
    showWorkspaceAgentPicker,
    t,
    taskUiReady,
    workspaceAgentOptions,
    workspaceCreateDraft
  } = model
  return (
    <PickerModal
      visible={taskUiReady && workspaceCreateDraft != null && showWorkspaceAgentPicker}
      title={t('tasks.workspaceCreateDrawer.agent', 'Agent')}
      options={workspaceAgentOptions}
      selected={resolvedWorkspaceAgent}
      onSelect={(agent) => {
        setWorkspaceAgentOverridden(true)
        setWorkspaceAgent(agent)
        setShowWorkspaceAgentPicker(false)
      }}
      onClose={() => setShowWorkspaceAgentPicker(false)}
      zIndex={TASK_SECONDARY_DRAWER_Z_INDEX + 1}
    />
  )
}
