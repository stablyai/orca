import { useCallback, useState } from 'react'
import { CircleAlert } from 'lucide-react-native'
import { useSafeAreaInsets } from 'react-native-safe-area-context'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useCollapsingTitle } from '../components/nav-bar/PageTitle'
import { LargeTitle } from '../ui/components/Bar'
import { EmptyState } from '../ui/components/EmptyState'
import { View } from '../ui/primitives'
import { HostBottomBar } from './host-bottom-bar'
import { HostConnectionStatus, HostScreenHeader } from './host-screen-header'
import { HostScreenOverlays } from './host-screen-overlays'
import { HostWorkspaceList } from './workspace-list/host-workspace-list'
import type { HostScreenController } from './use-host-screen-controller'

export function HostScreenView({ controller }: { controller: HostScreenController }) {
  const t = useMobileTranslation()
  const insets = useSafeAreaInsets()
  const [bottomBarHeight, setBottomBarHeight] = useState(0)
  const listRef = controller.activeWorktreeScroll.sectionListRef
  const scrollTo = useCallback(
    (offset: number) =>
      listRef.current?.getScrollResponder()?.scrollTo({ y: offset, animated: true }),
    [listRef]
  )
  const collapsingTitle = useCollapsingTitle(scrollTo)
  if (controller.state.error) {
    return (
      <View className="flex-1 bg-background">
        <EmptyState
          icon={CircleAlert}
          title={controller.state.error}
          action={{ label: t('common.back', 'Back'), onPress: controller.actions.leaveHost }}
        />
      </View>
    )
  }

  return (
    <View className="flex-1 bg-background">
      <View className="bg-background" style={{ paddingTop: insets.top }}>
        <HostScreenHeader controller={controller} collapsingTitle={collapsingTitle} />
      </View>
      <HostWorkspaceList
        controller={controller}
        bottomBarHeight={bottomBarHeight}
        pageTitle={{
          element: (
            <View>
              <LargeTitle
                title={controller.hostDisplay.title}
                onLayout={collapsingTitle.onTitleLayout}
              />
              <View className="flex-row px-4 pb-2">
                <HostConnectionStatus controller={controller} withReconnect />
              </View>
            </View>
          ),
          collapsing: collapsingTitle
        }}
      />
      <HostBottomBar controller={controller} onCoveredHeightChange={setBottomBarHeight} />
      <HostScreenOverlays controller={controller} />
    </View>
  )
}
