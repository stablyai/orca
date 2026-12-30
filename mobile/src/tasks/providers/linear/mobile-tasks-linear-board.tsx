import type { ConnectionPresentationModel } from '../../screen-state/use-mobile-tasks-connection-presentation'
import { View, Text, ScrollView, Pressable } from 'react-native'
import { spacing, pressedStyle } from '../../../theme/mobile-theme'
import { ChevronDown } from 'lucide-react-native'
import {
  ignoreKeptRowPress,
  renderMobileTasksListState
} from '../../task-list/mobile-tasks-list-state'
import { createLinearTask } from '../../item-detail/mobile-tasks-item-mapping'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'
import { linearIssueSecondaryParts } from '../../item-detail/mobile-tasks-reviewer-linear'
import { dragDismissesKeyboard } from '../../../platform/keyboard/drag-dismisses-keyboard'

export function renderMobileTasksLinearBoard(
  model: ConnectionPresentationModel,
  bottomBarHeight: number
) {
  const {
    colors,
    effectiveLinearDisplayProperties,
    insets,
    linearBoardSections,
    linearIssuesForView,
    mutatingStatus,
    styles,
    t,
    taskUiReady
  } = model
  // The last list, kept before Tasks is ready, is read-only.
  const setActionItem = taskUiReady ? model.setActionItem : ignoreKeptRowPress
  const setLinearStatusPickerItem = taskUiReady
    ? model.setLinearStatusPickerItem
    : ignoreKeptRowPress
  const listState = renderMobileTasksListState(model, linearIssuesForView.length, bottomBarHeight)
  if (listState) {
    return listState
  }
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={[
        styles.boardContainer,
        { paddingBottom: spacing.lg + Math.max(insets.bottom, bottomBarHeight) }
      ]}
    >
      {linearBoardSections.map((section) => (
        <View key={section.key} style={styles.boardColumn}>
          <View style={styles.boardHeader}>
            <View style={[styles.repoSectionDot, { backgroundColor: section.color }]} />
            <Text style={styles.boardTitle} numberOfLines={1}>
              {section.label}
            </Text>
            <Text style={styles.boardCount}>{section.issues.length}</Text>
          </View>
          <ScrollView showsVerticalScrollIndicator={false} {...dragDismissesKeyboard()}>
            {section.issues.map((issue) => (
              <Pressable
                key={issue.id}
                style={({ pressed }) => [styles.boardCard, pressed && styles.taskRowPressed]}
                onPress={() => {
                  setActionItem(
                    createLinearTask(issue) as Extract<TaskItem, { provider: 'linear' }>
                  )
                }}
              >
                <Text style={styles.taskTitle} numberOfLines={3}>
                  {issue.title}
                </Text>
                <Text style={styles.subtitle} numberOfLines={2}>
                  {linearIssueSecondaryParts(t, issue, effectiveLinearDisplayProperties).join(
                    ' · '
                  )}
                </Text>
                {effectiveLinearDisplayProperties.has('state') ? (
                  <Pressable
                    style={({ pressed }) => [
                      styles.statusPillSelf,
                      styles.linearStatePill,
                      pressed && pressedStyle
                    ]}
                    disabled={mutatingStatus}
                    accessibilityRole="button"
                    accessibilityLabel={t(
                      'tasks.linearList.changeStatusFrom',
                      'Change status from {{status}}',
                      {
                        status: issue.state.name
                      }
                    )}
                    onPress={(event) => {
                      event.stopPropagation()
                      setLinearStatusPickerItem(
                        createLinearTask(issue) as Extract<TaskItem, { provider: 'linear' }>
                      )
                    }}
                  >
                    <View
                      style={[
                        styles.linearStateDot,
                        { backgroundColor: issue.state.color || colors.textMuted }
                      ]}
                    />
                    <Text style={[styles.statusText, styles.statusTextFlex]} numberOfLines={1}>
                      {issue.state.name}
                    </Text>
                    <ChevronDown size={12} color={colors.textSecondary} />
                  </Pressable>
                ) : null}
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ))}
    </ScrollView>
  )
}
