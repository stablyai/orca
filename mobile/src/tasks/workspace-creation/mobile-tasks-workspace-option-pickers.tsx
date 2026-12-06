import { branchRefLabels, branchRefLabel } from '../../../../src/shared/git/refs/branch-ref-label'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { Pencil } from 'lucide-react-native'
import { View } from '../../ui/primitives'
import { Text } from '../../ui/components/Text'
import { SearchField } from '../../ui/components/SearchField'
import { Button } from '../../ui/components/Button'
import { IconButton } from '../../ui/components/IconButton'
import { Spinner } from '../../ui/components/Progress'
import { ListRow } from '../../ui/components/ListRow'
import { ListSection } from '../../ui/components/ListSection'
import { TASK_SECONDARY_DRAWER_Z_INDEX } from '../task-list/mobile-tasks-options'
import { SheetTitleBlock } from '../item-detail/mobile-tasks-detail-parts'

export function renderMobileTasksWorkspaceBaseBranchPicker(model: ConnectionPresentationModel) {
  const {
    clearWorkspaceBaseBranch,
    selectWorkspaceBaseBranch,
    setShowWorkspaceBaseBranchPicker,
    setWorkspaceBaseBranchQuery,
    showWorkspaceBaseBranchPicker,
    t,
    taskUiReady,
    workspaceBaseBranch,
    workspaceBaseBranchError,
    workspaceBaseBranchLoading,
    workspaceBaseBranchQuery,
    workspaceBaseBranchResults,
    workspaceCreateDraft
  } = model
  const labels = branchRefLabels(workspaceBaseBranchResults.map((branch) => branch.refName))
  return (
    <BottomDrawer
      visible={taskUiReady && workspaceCreateDraft != null && showWorkspaceBaseBranchPicker}
      onClose={() => setShowWorkspaceBaseBranchPicker(false)}
      zIndex={TASK_SECONDARY_DRAWER_Z_INDEX + 1}
    >
      {/* BottomDrawer still pads its content 16; Paper content carries its own 16, so it steps back out. */}
      <View className="-mx-4">
        <View>
          <SheetTitleBlock
            title={t('tasks.workspaceOptionPickers.baseBranchTitle', 'Start From')}
            subtitle={t(
              'tasks.workspaceOptionPickers.baseBranchSubtitle',
              'Pick an existing branch or ref.'
            )}
          />
          <View className="gap-2 pb-4">
            <SearchField
              value={workspaceBaseBranchQuery}
              onChangeText={setWorkspaceBaseBranchQuery}
              placeholder={t('tasks.workspaceOptionPickers.searchBranches', 'Search branches')}
              clearAccessibilityLabel={t('common.noMatch.clearSearch', 'Clear search')}
            />
            <ListSection variant="plain">
              <ListRow
                key="default"
                title={t('tasks.workspaceOptionPickers.defaultBranch', 'Default branch')}
                subtitle={t(
                  'tasks.workspaceOptionPickers.defaultBranchSubtitle',
                  "Use this repository's configured base"
                )}
                selected={workspaceBaseBranch === null}
                onPress={() => {
                  clearWorkspaceBaseBranch()
                }}
              />
              {workspaceBaseBranchResults.map((branch) => (
                <ListRow
                  key={`${branch.refName}:${branch.localBranchName}`}
                  title={labels.get(branch.refName) ?? branchRefLabel(branch.refName)}
                  subtitle={
                    branch.localBranchName !== branchRefLabel(branch.refName)
                      ? t('tasks.workspaceOptionPickers.branchName', 'Branch name: {{name}}', {
                          name: branch.localBranchName
                        })
                      : undefined
                  }
                  selected={workspaceBaseBranch?.refName === branch.refName}
                  onPress={() => {
                    selectWorkspaceBaseBranch(branch)
                  }}
                />
              ))}
            </ListSection>
            {workspaceBaseBranchLoading ? (
              <View className="items-center py-4">
                <Spinner />
              </View>
            ) : workspaceBaseBranchError ? (
              <Text variant="footnote" tone="danger" className="px-4">
                {workspaceBaseBranchError}
              </Text>
            ) : workspaceBaseBranchQuery.trim() && workspaceBaseBranchResults.length === 0 ? (
              <Text variant="subhead" tone="muted" className="px-4">
                {t('tasks.workspaceOptionPickers.noBranches', 'No branches match.')}
              </Text>
            ) : null}
          </View>
        </View>
      </View>
    </BottomDrawer>
  )
}

export function renderMobileTasksWorkspaceSparsePicker(model: ConnectionPresentationModel) {
  const {
    setShowWorkspaceSparsePicker,
    setWorkspaceSparsePresetId,
    showWorkspaceSparsePicker,
    startEditWorkspaceSparsePreset,
    startNewWorkspaceSparsePreset,
    t,
    taskUiReady,
    workspaceCreateDraft,
    workspaceSparsePresetId,
    workspaceSparsePresets,
    workspaceSparsePresetsLoaded,
    workspaceSparsePresetsLoading
  } = model
  return (
    <BottomDrawer
      visible={taskUiReady && workspaceCreateDraft != null && showWorkspaceSparsePicker}
      onClose={() => setShowWorkspaceSparsePicker(false)}
      zIndex={TASK_SECONDARY_DRAWER_Z_INDEX + 1}
    >
      <View className="-mx-4">
        <View>
          <SheetTitleBlock
            title={t('tasks.workspaceOptionPickers.sparseCheckoutTitle', 'Sparse Checkout')}
          />
          <ListSection variant="plain">
            <ListRow
              key="full"
              title={t('tasks.workspaceOptionPickers.fullCheckout', 'Full checkout')}
              subtitle={t(
                'tasks.workspaceOptionPickers.fullCheckoutSubtitle',
                'Use the whole repository'
              )}
              selected={workspaceSparsePresetId === null}
              onPress={() => {
                setWorkspaceSparsePresetId(null)
                setShowWorkspaceSparsePicker(false)
              }}
            />
            {workspaceSparsePresets.map((preset) => (
              <ListRow
                key={preset.id}
                title={preset.name}
                subtitle={preset.directories.join(', ')}
                selected={workspaceSparsePresetId === preset.id}
                trailing={
                  <IconButton
                    icon={Pencil}
                    accessibilityLabel={t(
                      'tasks.workspaceOptionPickers.editPreset',
                      'Edit {{name}}',
                      {
                        name: preset.name
                      }
                    )}
                    onPress={() => startEditWorkspaceSparsePreset(preset)}
                  />
                }
                onPress={() => {
                  setWorkspaceSparsePresetId(preset.id)
                  setShowWorkspaceSparsePicker(false)
                }}
              />
            ))}
          </ListSection>
          <View className="items-start px-4 pt-2 pb-4">
            <Button
              size="sm"
              variant="secondary"
              label={t('tasks.workspaceOptionPickers.newPreset', 'New preset')}
              disabled={!workspaceSparsePresetsLoaded || workspaceSparsePresetsLoading}
              onPress={startNewWorkspaceSparsePreset}
            />
          </View>
        </View>
      </View>
    </BottomDrawer>
  )
}
