import { useMemo } from 'react'
import type { AgentChildRowModel } from '../../../../../../src/shared/agent-status/presentation/agent-child-row-model'
import {
  backgroundTaskRowStopId,
  buildBackgroundTaskGroups,
  buildBackgroundTaskGroupsFromViews
} from '../../../../../../src/shared/agent-status/presentation/background-tasks/background-task-roster'
import { MobilePendingButton } from '../../../../components/controls/MobilePendingButton'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing, type as typeScale } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { mobileBackgroundTaskSay } from '../../input/tasks/mobile-background-task-copy'
import { useMobileBackgroundTaskStops } from '../../input/tasks/use-mobile-background-task-stops'
import type { MobileStructuredBackgroundTasks } from '../../input/tasks/use-mobile-structured-background-tasks'

function rowFor(
  rows: readonly AgentChildRowModel[],
  providerId: string
): AgentChildRowModel | undefined {
  for (const row of rows) {
    const found = row.providerId === providerId ? row : rowFor(row.owned, providerId)
    if (found) {
      return found
    }
  }
  return undefined
}

/** The open subagent's Stop, drawn only while its row in the agents strip can stop. */
export function MobileNativeChatSubagentSheetStop({
  agentId,
  name,
  tasks
}: {
  agentId: string
  name: string
  tasks: MobileStructuredBackgroundTasks
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { stopping, onStop } = useMobileBackgroundTaskStops(tasks)
  const { view, rowContext } = tasks
  const say = useMemo(() => mobileBackgroundTaskSay(t), [t])
  const stopId = useMemo(() => {
    // The strip's own grouping, so the row found here is the row the strip shows.
    const groups =
      view.children !== undefined
        ? buildBackgroundTaskGroupsFromViews(view.children, rowContext)
        : buildBackgroundTaskGroups(view.tasks, view.settledTasks, say)
    const row = rowFor(
      groups.flatMap((group) => group.tasks.map((entry) => entry.row)),
      agentId
    )
    return row ? backgroundTaskRowStopId(row, view.supportsStop) : null
  }, [agentId, rowContext, say, view])
  if (stopId === null) {
    return null
  }
  return (
    <MobilePendingButton
      label={t('chat.subagentGroup.stop', 'Stop')}
      accessibilityLabel={t('chat.subagentGroup.stopNamed', 'Stop {{name}}', { name })}
      hitSlop={6}
      style={styles.stop}
      labelStyle={styles.label}
      spinnerColor={colors.textPrimary}
      pending={stopping.taskIds.has(stopId)}
      onPress={() => onStop(stopId)}
    />
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  stop: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: spacing.sm
  },
  label: {
    ...typeScale.footnote,
    color: colors.textPrimary
  }
}))
