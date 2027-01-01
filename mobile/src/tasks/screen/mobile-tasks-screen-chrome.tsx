import { useContext } from 'react'
import { View } from 'react-native'
import { ChevronLeft, RefreshCw } from 'lucide-react-native'
import { MobileSegmentedControl } from '../../components/controls/MobileSegmentedControl'
import { NavBar } from '../../components/nav-bar/NavBar'
import { FoldListButton } from '../../components/nav-bar/FoldListButton'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { useHostProfile } from '../../host-catalog/use-host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { ListFoldContext } from '../../layout/list-fold'
import { useRefreshHint } from '../../query/refresh-hint'
import { spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import type { ProjectBoard } from '../project-board/use-project-board'
import type { TasksTab } from '../task-list/task-view'
import type { TaskTabLists } from '../task-list/use-task-list-place'
import { selectTasksTab } from './mobile-tasks-filter-selection'

type BoardRefresh = Pick<
  ProjectBoard,
  'githubProjectLoading' | 'githubProjectRefreshing' | 'pullingBoard' | 'refreshGitHubProject'
>

// Back, Tasks and Refresh, then the tabs: sources and filters live in the bar's filter sheet.
export function renderMobileTasksChrome(
  model: ConnectionPresentationModel & BoardRefresh,
  tabLists: TaskTabLists
) {
  return (
    <View ref={model.setTaskCopyFeedbackRootRef}>
      <MobileTasksNavBar model={model} tabLists={tabLists} />
    </View>
  )
}

function MobileTasksTabs({
  model,
  tabLists
}: {
  model: ConnectionPresentationModel
  tabLists: TaskTabLists
}) {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { tasksView } = model
  return (
    <MobileSegmentedControl<TasksTab>
      tabs
      fill
      onSheet
      segments={[
        { value: 'for-you', label: t('tasks.tabs.forYou', 'For you') },
        { value: 'issues', label: t('tasks.options.issues', 'Issues') },
        { value: 'prs', label: t('tasks.options.pullRequests', 'Pull requests') }
      ]}
      // A board has no tab; any of these leaves it.
      selected={tasksView === 'board' ? undefined : tasksView}
      onSelect={(tab) =>
        tab === tasksView ? tabLists.toTop.current?.() : selectTasksTab(model, tab)
      }
      testIDPrefix="mobile-tasks-tab-"
      style={styles.tabs}
    />
  )
}

function MobileTasksNavBar({
  model,
  tabLists
}: {
  model: ConnectionPresentationModel & BoardRefresh
  tabLists: TaskTabLists
}) {
  const {
    githubProjectLoading,
    githubProjectRefreshing,
    hostId,
    isGithubProjectSearch,
    loading,
    pullingBoard,
    pullingTasks,
    refreshGitHubProject,
    refreshTasks,
    refreshing,
    revalidating,
    router,
    taskUiReady
  } = model
  const t = useMobileTranslation()
  const showRefreshLine = useRefreshHint(revalidating)
  const fold = useContext(ListFoldContext)
  const host = useHostProfile(hostId)
  const hostTitle = useHostDisplay(host).title
  return (
    <NavBar
      grouped
      leading={
        <NavBarButton
          icon={ChevronLeft}
          onPress={() => router.back()}
          accessibilityLabel={t('common.back', 'Back')}
        />
      }
      title={t('tasks.screenChrome.title', 'Tasks')}
      // The host's name alone, as Automations and MCP show it; blank until it loads, never "Host".
      subtitle={host ? hostTitle : ''}
      trailing={
        <>
          <NavBarButton
            icon={RefreshCw}
            accessibilityLabel={t('common.refresh', 'Refresh')}
            disabled={!taskUiReady || loading || refreshing || githubProjectLoading}
            onPress={isGithubProjectSearch ? refreshGitHubProject : refreshTasks}
          />
          {fold ? <FoldListButton fold={fold} /> : null}
        </>
      }
      accessory={<MobileTasksTabs model={model} tabLists={tabLists} />}
      // A pull has its own spinner on the list it pulled.
      refreshing={
        !(isGithubProjectSearch ? pullingBoard : pullingTasks) &&
        (showRefreshLine || refreshing || githubProjectRefreshing)
      }
    />
  )
}

const stylesSheet = themedStyleSheet(() => ({
  tabs: { marginHorizontal: spacing.lg, marginTop: spacing.xs }
}))
