import { memo, useContext, useState } from 'react'
import { X } from 'lucide-react-native'
import { SessionDockColumn } from './SessionDockColumn'
import { SidebarPageDragContext } from './tabs/sidebar-page-drag'
import { useSidebarContentSwipe } from './tabs/use-sidebar-content-swipe'
import { dismissMobileSessionCreateWarningState } from './tabs/mobile-session-create-warning-state'
import { Banner } from '../ui/components/Banner'
import { IconButton } from '../ui/components/IconButton'
import { View } from '../ui/primitives'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import type { MobileSessionController } from './use-mobile-session-controller'
import { MobileSessionActiveContent } from './MobileSessionActiveContent'
import { MobileSessionCommandDock } from './MobileSessionCommandDock'
import { MobileDictationLiveContext } from '../dictation/mobile-dictation-live-context'
import { useMobileDictationLive } from '../dictation/use-mobile-dictation-live'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'
import { MobileSessionDockOverlapContext } from './mobile-session-dock-overlap'

// Memoized so sidebar shown/open transitions never re-render the live chat or terminal subtree.
export const MobileSessionContentRow = memo(function MobileSessionContentRow({
  controller
}: {
  controller: MobileSessionController
}) {
  const t = useMobileTranslation()
  const {
    hostId,
    worktreeId,
    worktreeName,
    activePanel,
    setActivePanel,
    sessionContentRowWidth,
    canDockPanel,
    setCreateWarningState,
    createWarning,
    dictation,
    cancelDictation,
    handleSessionContentRowLayout
  } = controller
  const dictationLive = useMobileDictationLive(dictation, cancelDictation, hostId)
  // The phone dock's open keys cover the terminal's bottom; its output lifts by that much.
  const [dockOverlap, setDockOverlap] = useState(0)
  const [terminalHeight, setTerminalHeight] = useState(0)
  // A leftward swipe across a chat, a note or a terminal opens the tabs sidebar (a terminal decides
  // its own touches and hands the swipe over). A browser tab's page and diffs take their own swipes.
  const swipeOpensSidebar = useSidebarContentSwipe(
    useContext(SidebarPageDragContext),
    controller.showNativeChat ||
      controller.activeMarkdownTab != null ||
      controller.activeSessionTab?.type === 'terminal'
  )
  return (
    <View className="flex-1 flex-row" onLayout={handleSessionContentRowLayout}>
      <View ref={swipeOpensSidebar} className="min-w-0 flex-1">
        {createWarning.setupUpdate ? (
          // The update notice in the banner's place: its row, then the same dismiss.
          <View className="flex-row items-center border-b-[0.5px] border-separator bg-card pr-1">
            <View className="min-w-0 flex-1">
              <HostUpdateNotice
                variant="row"
                feature={t(
                  'session.contentRow.setupNeedsNewerOrca',
                  'Setup was approved. Running it here needs a newer version.'
                )}
              />
            </View>
            <CreateWarningDismiss
              label={t('session.contentRow.dismissSetupUpdateNotice', 'Dismiss update notice')}
              onPress={() =>
                setCreateWarningState((current) =>
                  dismissMobileSessionCreateWarningState(current, 'setupUpdate')
                )
              }
            />
          </View>
        ) : null}
        {createWarning.text ? (
          <Banner
            tone="warning"
            title={createWarning.text}
            className="mx-3 mt-2"
            dismissAccessibilityLabel={t(
              'session.contentRow.dismissCreationWarning',
              'Dismiss workspace creation warning'
            )}
            onDismiss={() =>
              setCreateWarningState((current) =>
                dismissMobileSessionCreateWarningState(current, 'text')
              )
            }
          />
        ) : null}
        <MobileDictationLiveContext.Provider value={dictationLive}>
          <MobileSessionDockOverlapContext.Provider value={dockOverlap}>
            <MobileSessionActiveContent
              controller={controller}
              onTerminalHeightChange={setTerminalHeight}
            />
          </MobileSessionDockOverlapContext.Provider>
          {/* Why: translate instead of resize so keyboard toggles don't trigger a server-side PTY viewport change. */}
          <MobileSessionCommandDock
            controller={controller}
            terminalHeight={terminalHeight}
            onOverlapChange={setDockOverlap}
          />
        </MobileDictationLiveContext.Provider>
      </View>
      {canDockPanel && activePanel !== null && (
        <SessionDockColumn
          activePanel={activePanel}
          hostId={hostId}
          worktreeId={worktreeId}
          name={worktreeName || ''}
          itemsOpen={controller.botPanel}
          itemsSlot={controller.botItemsPageSlot}
          availableWidth={sessionContentRowWidth}
          onRequestClose={() => setActivePanel(null)}
        />
      )}
    </View>
  )
})

function CreateWarningDismiss(props: { label: string; onPress: () => void }) {
  return <IconButton icon={X} accessibilityLabel={props.label} onPress={props.onPress} />
}
