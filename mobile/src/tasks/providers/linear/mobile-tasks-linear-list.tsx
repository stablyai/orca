import type { ConnectionPresentationModel } from '../../screen-state/use-mobile-tasks-connection-presentation'
import { FlatList, StyleSheet } from 'react-native'
import { MotionSurface, Pressable, ScrollView, View } from '../../../ui/primitives'
import { Text } from '../../../ui/components/Text'
import { Icon } from '../../../ui/icon'
import { ChevronDownGlyph } from '../../../ui/glyphs'
import { pressFillStyle, pressScaleStyle } from '../../../ui/press'
import { useReduceMotion } from '../../../platform/accessibility/use-reduced-motion'
import { useUiColors } from '../../../ui/theme/use-ui-colors'
import { MobileTaskListHeader, MobileTaskRow } from '../../task-list/mobile-task-row'
import type { MobileColorScheme } from '../../../theme/mobile-theme'
import {
  ignoreKeptRowPress,
  renderMobileTasksListState
} from '../../task-list/mobile-tasks-list-state'
import { createLinearTask } from '../../item-detail/mobile-tasks-item-mapping'
import type { TaskItem } from '../../mobile-tasks-project-workspace-types'
import { linearIssueSecondaryParts } from '../../item-detail/mobile-tasks-reviewer-linear'

export function renderMobileTasksLinearList(
  model: ConnectionPresentationModel,
  colorScheme: MobileColorScheme,
  bottomBarHeight: number
) {
  const {
    uiColors,
    effectiveLinearDisplayProperties,
    insets,
    linearBoardSections,
    linearIssuesForView,
    linearFilterLabel,
    linearListEntries,
    linearViewMode,
    mutatingStatus,
    refreshTasks,
    refreshing,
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
  return linearViewMode === 'board' ? (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerClassName="gap-3 p-4"
      contentContainerStyle={{ paddingBottom: 16 + Math.max(insets.bottom, bottomBarHeight) }}
    >
      {linearBoardSections.map((section) => (
        <View key={section.key} className="max-h-full w-[280px] overflow-hidden rounded-lg bg-fill">
          <View className="flex-row items-center gap-2 px-3 py-2">
            {/* Linear's own state colour. */}
            <View className="size-2 rounded-full" style={{ backgroundColor: section.color }} />
            <Text variant="subhead" weight="semibold" numberOfLines={1} className="flex-1">
              {section.label}
            </Text>
            <Text variant="footnote" tone="muted">
              {section.issues.length}
            </Text>
          </View>
          <View className="bg-separator" style={{ height: StyleSheet.hairlineWidth }} />
          <ScrollView showsVerticalScrollIndicator={false} contentContainerClassName="gap-2 p-2">
            {section.issues.map((issue) => (
              <LinearBoardCard
                key={issue.id}
                title={issue.title}
                secondary={linearIssueSecondaryParts(issue, effectiveLinearDisplayProperties).join(
                  ' · '
                )}
                state={
                  effectiveLinearDisplayProperties.has('state')
                    ? {
                        name: issue.state.name,
                        color: issue.state.color || uiColors.mutedForeground,
                        disabled: mutatingStatus,
                        accessibilityLabel: t(
                          'tasks.linearList.changeStatusFrom',
                          'Change status from {{status}}',
                          { status: issue.state.name }
                        ),
                        onPress: () =>
                          setLinearStatusPickerItem(
                            createLinearTask(issue) as Extract<TaskItem, { provider: 'linear' }>
                          )
                      }
                    : null
                }
                onPress={() => {
                  setActionItem(
                    createLinearTask(issue) as Extract<TaskItem, { provider: 'linear' }>
                  )
                }}
              />
            ))}
          </ScrollView>
        </View>
      ))}
    </ScrollView>
  ) : (
    <FlatList
      data={linearListEntries}
      extraData={colorScheme}
      keyExtractor={(entry) =>
        entry.type === 'section' ? `linear-section:${entry.section.key}` : entry.issue.id
      }
      contentContainerStyle={{ paddingBottom: 16 + Math.max(insets.bottom, bottomBarHeight) }}
      ListHeaderComponent={
        linearListEntries[0]?.type === 'section' ? undefined : (
          <MobileTaskListHeader title={linearFilterLabel} first />
        )
      }
      refreshing={refreshing}
      onRefresh={refreshTasks}
      renderItem={({ item: entry, index }) => {
        if (entry.type === 'section') {
          return (
            <MobileTaskListHeader
              title={entry.section.label}
              trailing={String(entry.section.issues.length)}
              first={index === 0}
            />
          )
        }
        const issue = entry.issue
        const linearTask = createLinearTask(issue) as Extract<TaskItem, { provider: 'linear' }>
        const edge = (neighbour: (typeof linearListEntries)[number] | undefined) =>
          neighbour === undefined || neighbour.type === 'section'
        return (
          <MobileTaskRow
            item={linearTask}
            last={edge(linearListEntries[index + 1])}
            subtitle={[
              effectiveLinearDisplayProperties.has('state') ? issue.state.name : '',
              ...linearIssueSecondaryParts(issue, effectiveLinearDisplayProperties)
            ]
              .filter(Boolean)
              .join(' · ')}
            onPress={() => setActionItem(linearTask)}
          />
        )
      }}
    />
  )
}

type LinearBoardState = {
  name: string
  color: string
  disabled: boolean
  accessibilityLabel: string
  onPress: () => void
}

// Not in Paper: a board card is a card on the column's fill; its state opens the status picker.
function LinearBoardCard({
  title,
  secondary,
  state,
  onPress
}: {
  title: string
  secondary: string
  state: LinearBoardState | null
  onPress: () => void
}) {
  const colors = useUiColors()
  const reduceMotion = useReduceMotion()
  return (
    <Pressable onPress={onPress}>
      {({ pressed }) => (
        <MotionSurface
          className="gap-1 rounded-md p-3"
          style={pressFillStyle(pressed, colors.fillPressed, colors.card)}
        >
          <Text variant="headline" numberOfLines={3}>
            {title}
          </Text>
          <Text variant="subhead" tone="muted" numberOfLines={2}>
            {secondary}
          </Text>
          {state ? (
            <Pressable
              disabled={state.disabled}
              accessibilityRole="button"
              accessibilityLabel={state.accessibilityLabel}
              hitSlop={6}
              className="mt-1 self-start"
              onPress={(event) => {
                event.stopPropagation()
                state.onPress()
              }}
            >
              {({ pressed: statePressed }) => (
                <MotionSurface
                  className="h-8 max-w-[200px] flex-row items-center gap-2 rounded-full bg-fill px-3"
                  style={pressScaleStyle(statePressed, reduceMotion)}
                >
                  {/* Linear's own state colour. */}
                  <View className="size-2 rounded-full" style={{ backgroundColor: state.color }} />
                  <Text variant="subhead" numberOfLines={1} className="shrink">
                    {state.name}
                  </Text>
                  <Icon icon={ChevronDownGlyph} size={16} color={colors.mutedForeground} />
                </MotionSurface>
              )}
            </Pressable>
          ) : null}
        </MotionSurface>
      )}
    </Pressable>
  )
}
