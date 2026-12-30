import type { ConnectionPresentationModel } from '../../screen-state/use-mobile-tasks-connection-presentation'
import { KeyedBottomDrawer } from '../../../components/bottom-drawer/keyed-bottom-drawer'
import { View, Text, ActivityIndicator } from 'react-native'
import { ListGroup, ListRow } from '../../../components/list/ListGroup'
import { TASK_SECONDARY_DRAWER_Z_INDEX } from '../../task-list/mobile-tasks-options'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'

const issueKey = (item: Extract<TaskItem, { provider: 'linear' }>) => item.key

export function renderMobileTasksLinearStatusPicker(model: ConnectionPresentationModel) {
  const {
    actionItem,
    colors,
    items,
    linearStates,
    linearStatesError,
    linearStatesLoading,
    linearStatusPickerItem,
    setLinearStatus,
    setLinearStatusPickerItem,
    styles,
    t,
    taskUiReady
  } = model
  return (
    <KeyedBottomDrawer
      sheet={taskUiReady ? linearStatusPickerItem : null}
      sheetKey={issueKey}
      onClose={() => setLinearStatusPickerItem(null)}
      zIndex={TASK_SECONDARY_DRAWER_Z_INDEX}
    >
      {(item) => {
        // The issue as it is now, so the tick moves while the sheet leaves.
        const live = [actionItem, ...items].find((candidate) => candidate?.key === item.key)
        const shown = live?.provider === 'linear' ? live : item
        return (
          <>
            <View style={styles.sheetHeader}>
              <Text style={styles.sheetTitle}>
                {t('tasks.filterPickers.changeStatus', 'Change Status')}
              </Text>
              <Text style={styles.sheetSubtitle}>{item.source.identifier}</Text>
            </View>
            <ListGroup>
              {linearStatesLoading ? (
                <View style={styles.detailLoadingInline}>
                  <ActivityIndicator size="small" color={colors.textSecondary} />
                  <Text style={styles.detailMuted}>
                    {t('tasks.filterPickers.loadingStates', 'Loading states...')}
                  </Text>
                </View>
              ) : linearStatesError ? (
                <Text style={[styles.emptyInlineText, styles.errorText]}>{linearStatesError}</Text>
              ) : linearStates.length === 0 ? (
                <Text style={styles.emptyInlineText}>
                  {t('tasks.filterPickers.noStates', 'No states available')}
                </Text>
              ) : (
                linearStates.map((state) => (
                  <ListRow
                    key={state.id}
                    title={state.name}
                    leading={
                      <View
                        style={[
                          styles.pickerRepoDot,
                          { backgroundColor: state.color || colors.textMuted }
                        ]}
                      />
                    }
                    selected={state.name === shown.status}
                    onPress={() => {
                      void setLinearStatus(shown, state)
                      setLinearStatusPickerItem(null)
                    }}
                  />
                ))
              )}
            </ListGroup>
          </>
        )
      }}
    </KeyedBottomDrawer>
  )
}
