import type { ConnectionPresentationModel } from '../../screen-state/use-mobile-tasks-connection-presentation'
import { BottomDrawer } from '../../../components/bottom-drawer/BottomDrawer'
import { View } from '../../../ui/primitives'
import { Text } from '../../../ui/components/Text'
import { Spinner } from '../../../ui/components/Progress'
import { ListRow } from '../../../ui/components/ListRow'
import { ListSection } from '../../../ui/components/ListSection'
import { SheetTitleBlock } from '../../item-detail/mobile-tasks-detail-parts'
import { TASK_SECONDARY_DRAWER_Z_INDEX } from '../../task-list/mobile-tasks-options'

export function renderMobileTasksLinearStatusPicker(model: ConnectionPresentationModel) {
  const {
    uiColors,
    linearStates,
    linearStatesError,
    linearStatesLoading,
    linearStatusPickerItem,
    mutatingStatus,
    setLinearStatus,
    setLinearStatusPickerItem,
    t,
    taskUiReady
  } = model
  return (
    <BottomDrawer
      visible={taskUiReady && linearStatusPickerItem !== null}
      onClose={() => setLinearStatusPickerItem(null)}
      zIndex={TASK_SECONDARY_DRAWER_Z_INDEX}
    >
      {/* BottomDrawer still pads its content 16; Paper content carries its own 16, so it steps back out. */}
      <View className="-mx-4">
        <SheetTitleBlock
          title={t('tasks.filterPickers.changeStatus', 'Change Status')}
          subtitle={
            linearStatusPickerItem?.source.identifier ??
            t('tasks.filterPickers.linearIssue', 'Linear issue')
          }
        />
        <ListSection variant="plain" className="pb-4">
          {linearStatesLoading ? (
            <View key="loading" className="flex-row px-4">
              <Spinner label={t('tasks.filterPickers.loadingStates', 'Loading states...')} />
            </View>
          ) : linearStatesError ? (
            <Text key="error" variant="subhead" tone="danger" className="px-4 pb-3">
              {linearStatesError}
            </Text>
          ) : linearStates.length === 0 ? (
            <Text key="empty" variant="subhead" tone="muted" className="px-4 pb-3">
              {t('tasks.filterPickers.noStates', 'No states available')}
            </Text>
          ) : (
            linearStates.map((state) => (
              <ListRow
                key={state.id}
                title={state.name}
                subtitle={state.type}
                leading={{
                  kind: 'custom',
                  width: 24,
                  node: (
                    // Linear's own state colour.
                    <View
                      className="size-2 self-center rounded-full"
                      style={{ backgroundColor: state.color || uiColors.mutedForeground }}
                    />
                  )
                }}
                selected={
                  state.name === linearStatusPickerItem?.source.state.name &&
                  state.type === linearStatusPickerItem?.source.state.type
                }
                disabled={mutatingStatus}
                onPress={() => {
                  if (!linearStatusPickerItem) {
                    return
                  }
                  void setLinearStatus(linearStatusPickerItem, state, {
                    closeDetail: false
                  }).then(() => setLinearStatusPickerItem(null))
                }}
              />
            ))
          )}
        </ListSection>
      </View>
    </BottomDrawer>
  )
}
