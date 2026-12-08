import { useRef, useState } from 'react'
import type { ConnectionPresentationModel } from '../screen-state/use-mobile-tasks-connection-presentation'
import { NavBar } from '../../components/nav-bar/NavBar'
import { NavBarButton } from '../../components/nav-bar/NavBarButton'
import { PullDownMenu } from '../../components/nav-bar/PullDownMenu'
import { View } from 'react-native'
import { ChevronLeft, Ellipsis, RefreshCw } from '../../components/icons/app-icons'
import { useHostProfile } from '../../host-catalog/use-host-profile'
import { useHostDisplay } from '../../host-descriptors/use-host-display'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useRefreshHint } from '../../query/refresh-hint'

// Back, Tasks and ⋯ only: filters live in the bar's filter sheet, search at the bottom.
export function renderMobileTasksChrome(model: ConnectionPresentationModel) {
  return (
    <View ref={model.setTaskCopyFeedbackRootRef} style={model.styles.topChrome}>
      <MobileTasksNavBar model={model} />
    </View>
  )
}

function MobileTasksNavBar({ model }: { model: ConnectionPresentationModel }) {
  const {
    githubMode,
    githubProjectLoading,
    hostId,
    loading,
    provider,
    refreshGitHubProject,
    refreshTasks,
    refreshing,
    revalidating,
    router,
    taskUiReady
  } = model
  const t = useMobileTranslation()
  const showRefreshLine = useRefreshHint(revalidating)
  const host = useHostProfile(hostId)
  const hostTitle = useHostDisplay(host).title
  const menuAnchor = useRef(null)
  const [menuOpen, setMenuOpen] = useState(false)
  return (
    <>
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
          <NavBarButton
            ref={menuAnchor}
            icon={Ellipsis}
            accessibilityLabel={t('tasks.screenChrome.more', 'More')}
            onPress={() => setMenuOpen(true)}
          />
        }
        refreshing={showRefreshLine}
      />
      <PullDownMenu
        visible={menuOpen}
        anchorRef={menuAnchor}
        onClose={() => setMenuOpen(false)}
        groups={[
          [
            {
              label: t('common.refresh', 'Refresh'),
              icon: RefreshCw,
              // The page's lists can't be pulled to refresh in the WebView, so this is the way to re-read.
              disabled: !taskUiReady || loading || refreshing || githubProjectLoading,
              onPress: () => {
                if (provider === 'github' && githubMode === 'project') {
                  refreshGitHubProject()
                  return
                }
                refreshTasks()
              }
            }
          ]
        ]}
      />
    </>
  )
}
