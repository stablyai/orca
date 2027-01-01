import { useCallback, useContext, useMemo } from 'react'
import { SectionList, type SectionListRenderItemInfo } from 'react-native'
import { CircleDashed, Lock } from 'lucide-react-native'
import { EMPTY_PROJECT_GROUP_KEY } from '#shared/github/projects/project-group-sort'
import { SectionHeader } from '../../components/list/ListGroup'
import { RefreshControl } from '../../components/list/RefreshControl'
import { FoldRow, useSectionFolds } from '../../components/list/section-fold'
import { intlLocaleFor } from '../../i18n/ui-intl-locale'
import { useMobileTranslation, useMobileUiLocale } from '../../i18n/use-mobile-translation'
import { PickedRowContext } from '../../layout/list-beside'
import { useReduceMotion } from '../../platform/accessibility/use-reduced-motion'
import { dragDismissesKeyboard } from '../../platform/keyboard/drag-dismisses-keyboard'
import { spacing } from '../../theme/mobile-theme'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { projectRowStatusLabel } from '../item-detail/mobile-tasks-item-mapping'
import { carryProjectRowCommentDraft } from '../item-detail/task-draft-rows'
import { readTaskDetailAhead } from '../item-detail/task-detail-read-ahead'
import type { TaskItem } from '../mobile-tasks-project-workspace-types'
import type { GitHubProjectRow } from '../mobile-tasks-view-state-types'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { TaskListRow, TaskRow } from '../task-list/TaskListRow'
import { projectGroupDates, projectRowFieldLine } from './mobile-tasks-project-fields'
import { projectRowTasks } from './project-row-task'
import type { ProjectBoard } from './use-project-board'
import type { ProjectBoardSection } from './use-project-board-rows'

const foldKeyOf = (section: ProjectBoardSection) => section.key
const isClosed = (section: ProjectBoardSection) => section.closed
const withData = (
  section: ProjectBoardSection,
  data: readonly GitHubProjectRow[]
): ProjectBoardSection => ({ ...section, data })

/** The open view's rows, under a heading for each group that folds them. */
export function GitHubProjectRows({
  model,
  openCard,
  bottomBarHeight
}: {
  model: ConnectionPresentationModel & ProjectBoard
  /** A draft has no issue whose page could open. */
  openCard: (row: GitHubProjectRow) => void
  bottomBarHeight: number
}) {
  const t = useMobileTranslation()
  const intlLocale = intlLocaleFor(useMobileUiLocale())
  const colors = useMobileColors()
  const reduced = useReduceMotion()
  const picked = useContext(PickedRowContext)
  const {
    activeGitHubProjectHost,
    client,
    findProjectRowRepo,
    githubProjectGroupField: groupField,
    githubProjectSections,
    githubProjectSummaryFields,
    hostId,
    insets,
    pullBoard,
    pullingBoard,
    setActionItem,
    setCollapsedGitHubProjectGroups,
    visibleGitHubProjectRows,
    workspaceFor
  } = model
  const folds = useSectionFolds<GitHubProjectRow, ProjectBoardSection>({
    sections: githubProjectSections,
    foldKeyOf,
    isClosed,
    withData,
    reduced
  })
  const { begin, phaseOf } = folds
  const tasks = useMemo(
    () =>
      projectRowTasks(visibleGitHubProjectRows, { activeGitHubProjectHost, findProjectRowRepo }),
    [activeGitHubProjectHost, findProjectRowRepo, visibleGitHubProjectRows]
  )
  // The heading already says the field the rows are grouped by.
  const fields = useMemo(
    () => githubProjectSummaryFields.filter(({ id }) => id !== groupField?.id),
    [githubProjectSummaryFields, groupField]
  )
  const openTask = useCallback(
    (task: TaskItem) => {
      if (task.provider === 'github') {
        setActionItem(task)
        const rowId = [...tasks].find(([, rowTask]) => rowTask === task)?.[0]
        if (rowId) {
          void carryProjectRowCommentDraft(hostId, rowId, task)
        }
      }
    },
    [hostId, setActionItem, tasks]
  )
  const readTaskAhead = useCallback(
    (task: TaskItem) => client && readTaskDetailAhead(client, task),
    [client]
  )
  const renderRow = useCallback(
    ({
      item: row,
      index,
      section
    }: SectionListRenderItemInfo<GitHubProjectRow, ProjectBoardSection>) => {
      const task = tasks.get(row.id)
      const details = projectRowFieldLine(t, row, fields)
      const status = projectRowStatusLabel(row, t)
      const restricted = row.itemType === 'REDACTED'
      return (
        <FoldRow phase={phaseOf(section, index)} reduced={reduced}>
          {task ? (
            <TaskListRow
              item={task}
              workspace={workspaceFor(task)}
              details={details}
              readAhead={readTaskAhead}
              onPress={openTask}
            />
          ) : (
            <TaskRow
              lit={picked === row.id}
              glyph={{ icon: restricted ? Lock : CircleDashed, color: colors.textMuted }}
              title={row.content.title}
              spoken={[]}
              line={{ text: [status, details].filter(Boolean).join(' · ') }}
              at={row.updatedAt}
              accessibilityRole={restricted ? undefined : 'button'}
              onPress={restricted ? undefined : () => openCard(row)}
            />
          )}
        </FoldRow>
      )
    },
    [
      colors,
      fields,
      openCard,
      openTask,
      picked,
      readTaskAhead,
      phaseOf,
      reduced,
      t,
      tasks,
      workspaceFor
    ]
  )
  const toggle = (key: string) => {
    begin(key)
    setCollapsedGitHubProjectGroups((current) => {
      const next = new Set(current)
      if (!next.delete(key)) {
        next.add(key)
      }
      return next
    })
  }
  return (
    <SectionList<GitHubProjectRow, ProjectBoardSection>
      sections={folds.sections}
      keyExtractor={(row) => row.id}
      renderItem={renderRow}
      renderSectionHeader={({ section: { closed, group, key } }) =>
        groupField ? (
          <SectionHeader
            title={
              key === EMPTY_PROJECT_GROUP_KEY
                ? t('tasks.githubProjectList.noField', 'No {{field}}', { field: groupField.name })
                : group.label || t('tasks.githubProjectList.items', 'Items')
            }
            count={group.rows.length}
            trailing={projectGroupDates(t, group, intlLocale)}
            variant="prominent"
            first={key === githubProjectSections[0]?.key}
            expanded={!closed}
            onToggle={() => toggle(key)}
          />
        ) : null
      }
      stickySectionHeadersEnabled={false}
      contentContainerStyle={{
        paddingBottom: spacing.lg + Math.max(insets.bottom, bottomBarHeight)
      }}
      refreshControl={<RefreshControl refreshing={pullingBoard} onRefresh={pullBoard} />}
      {...dragDismissesKeyboard()}
    />
  )
}
