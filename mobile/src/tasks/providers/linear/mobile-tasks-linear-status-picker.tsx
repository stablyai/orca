import type { ConnectionPresentationModel } from '../../screen-state/use-mobile-tasks-connection-presentation'
import { KeyedBottomDrawer } from '../../../components/bottom-drawer/keyed-bottom-drawer'
import { View, Text } from 'react-native'
import { ListGroup, ListRow } from '../../../components/list/ListGroup'
import { TASK_SECONDARY_DRAWER_Z_INDEX } from '../../task-list/mobile-tasks-options'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'
import { WaitSpinner } from '../../../components/feedback/WaitSpinner'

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
    retryLinearStates,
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
                <WaitSpinner style={styles.detailLoadingInline}>
                  <Text style={styles.detailMuted}>
                    {t('tasks.filterPickers.loadingStates', 'Loading states...')}
                  </Text>
                </WaitSpinner>
              ) : linearStatesError ? (
                [
                  <ListRow key="error" title={linearStatesError} />,
                  <ListRow
                    key="retry"
                    title={t('common.retry', 'Retry')}
                    accent
                    onPress={retryLinearStates}
                  />
                ]
              ) : linearStates.length === 0 ? (
                <ListRow title={t('tasks.filterPickers.noStates', 'No states available')} />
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
