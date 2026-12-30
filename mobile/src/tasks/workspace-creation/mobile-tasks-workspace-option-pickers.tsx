import { branchRefLabels, branchRefLabel } from '../../../../src/shared/git/refs/branch-ref-label'
import type { WorkspaceCreationSheetsModel } from './workspace-creation-sheets'
import { BottomDrawer } from '../../components/bottom-drawer/BottomDrawer'
import { View, Text, Pressable, ActivityIndicator } from 'react-native'
import { TextField } from '../../components/composer-input/TextField'
import { Search, Pencil } from 'lucide-react-native'
import { pressedStyle } from '../../theme/mobile-theme'
import { TASK_SECONDARY_DRAWER_Z_INDEX } from '../task-list/mobile-tasks-options'
import { ListGroup, ListRow } from '../../components/list/ListGroup'

export function renderMobileTasksWorkspaceBaseBranchPicker(model: WorkspaceCreationSheetsModel) {
  const {
    clearWorkspaceBaseBranch,
    colors,
    composerInputStyles,
    form,
    selectWorkspaceBaseBranch,
    styles,
    t,
    taskUiReady,
    updateForm
  } = model
  const labels = branchRefLabels(form.baseBranchResults.map((branch) => branch.refName))
  return (
    <BottomDrawer
      visible={taskUiReady && form.target != null && form.showBaseBranchPicker}
      onClose={() => updateForm({ showBaseBranchPicker: false })}
      zIndex={TASK_SECONDARY_DRAWER_Z_INDEX + 1}
    >
      <View>
        <View style={styles.sheetHeader}>
          <Text style={styles.sheetTitle}>
            {t('tasks.workspaceOptionPickers.baseBranchTitle', 'Start From')}
          </Text>
          <Text style={styles.sheetSubtitle}>
            {t(
              'tasks.workspaceOptionPickers.baseBranchSubtitle',
              'Pick an existing branch or ref.'
            )}
          </Text>
        </View>
        <View style={styles.pickerStack}>
          <TextField
            value={form.baseBranchQuery}
            onChangeText={(baseBranchQuery) => updateForm({ baseBranchQuery })}
            placeholder={t('tasks.workspaceOptionPickers.searchBranches', 'Search branches')}
            leading={<Search size={16} color={colors.textMuted} />}
            style={composerInputStyles.filledField}
            autoCapitalize="none"
            autoCorrect={false}
          />
          <ListGroup>
            <ListRow
              key="default"
              title={t('tasks.workspaceOptionPickers.defaultBranch', 'Default branch')}
              subtitle={t(
                'tasks.workspaceOptionPickers.defaultBranchSubtitle',
                "Use this repository's configured base"
              )}
              selected={form.baseBranch === null}
              onPress={() => {
                clearWorkspaceBaseBranch()
              }}
            />
            {form.baseBranchResults.map((branch) => (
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
                selected={form.baseBranch?.refName === branch.refName}
                onPress={() => {
                  selectWorkspaceBaseBranch(branch)
                }}
              />
            ))}
          </ListGroup>
          {form.baseBranchLoading ? (
            <View style={styles.drawerLoadingRow}>
              <ActivityIndicator size="small" color={colors.textSecondary} />
            </View>
          ) : form.baseBranchError ? (
            <Text style={styles.detailError}>{form.baseBranchError}</Text>
          ) : form.baseBranchQuery.trim() && form.baseBranchResults.length === 0 ? (
            <Text style={styles.detailMuted}>
              {t('tasks.workspaceOptionPickers.noBranches', 'No branches match.')}
            </Text>
          ) : null}
        </View>
      </View>
    </BottomDrawer>
  )
}

export function renderMobileTasksWorkspaceSparsePicker(model: WorkspaceCreationSheetsModel) {
  const {
    colors,
    form,
    startEditWorkspaceSparsePreset,
    startNewWorkspaceSparsePreset,
    styles,
    t,
    taskUiReady,
    updateForm
  } = model
  return (
    <BottomDrawer
      visible={taskUiReady && form.target != null && form.showSparsePicker}
      onClose={() => updateForm({ showSparsePicker: false })}
      zIndex={TASK_SECONDARY_DRAWER_Z_INDEX + 1}
    >
      <View>
        <View style={styles.sheetHeader}>
          <Text style={styles.sheetTitle}>
            {t('tasks.workspaceOptionPickers.sparseCheckoutTitle', 'Sparse Checkout')}
          </Text>
        </View>
        <ListGroup>
          <ListRow
            key="full"
            title={t('tasks.workspaceOptionPickers.fullCheckout', 'Full checkout')}
            subtitle={t(
              'tasks.workspaceOptionPickers.fullCheckoutSubtitle',
              'Use the whole repository'
            )}
            selected={form.sparsePresetId === null}
            onPress={() => {
              updateForm({ sparsePresetId: null, showSparsePicker: false })
            }}
          />
          {form.sparsePresets.map((preset) => (
            <ListRow
              key={preset.id}
              title={preset.name}
              subtitle={preset.directories.join(', ')}
              selected={form.sparsePresetId === preset.id}
              accessory={
                <Pressable
                  style={({ pressed }) => [styles.iconActionButton, pressed && pressedStyle]}
                  accessibilityRole="button"
                  accessibilityLabel={t(
                    'tasks.workspaceOptionPickers.editPreset',
                    'Edit {{name}}',
                    {
                      name: preset.name
                    }
                  )}
                  onPress={() => startEditWorkspaceSparsePreset(preset)}
                >
                  <Pencil size={15} color={colors.textMuted} />
                </Pressable>
              }
              onPress={() => {
                updateForm({ sparsePresetId: preset.id, showSparsePicker: false })
              }}
            />
          ))}
        </ListGroup>
        <Pressable
          style={({ pressed }) => [
            styles.inlineSaveButton,
            !form.sparsePresetsLoaded || form.sparsePresetsLoading
              ? styles.fieldButtonDisabled
              : undefined,
            pressed && pressedStyle
          ]}
          disabled={!form.sparsePresetsLoaded || form.sparsePresetsLoading}
          onPress={startNewWorkspaceSparsePreset}
          accessibilityRole="button"
        >
          <Text style={styles.inlineSaveText}>
            {t('tasks.workspaceOptionPickers.newPreset', 'New preset')}
          </Text>
        </Pressable>
      </View>
    </BottomDrawer>
  )
}
