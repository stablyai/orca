import { useRef, useState } from 'react'
import type { HostInstance } from 'react-native'
import { sessionTabPaneKey } from '#shared/remote-runtime/session-graph/session-tab-pane-key'
import { rowNeedsYou, type AgentListRow } from '../../agents/agent-list-rows'
import { CountBadge } from '../../components/feedback/CountBadge'
import { NavBarButton, NavBarButtonGroup } from '../../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { NavRailSlot, useNavRailRoomOverKeyboard } from '../../layout/nav-rail'
import { useSideRailStrip } from '../../layout/side-rail'
import { useOpenHomeTab } from '../../navigation/home-tab-request'
import { useRouteHandoff } from '../../navigation/route-handoff'
import { useNativeLauncher } from '../../new-workspace/use-native-launcher'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import type { MobileSessionGroups } from '../mobile-session-groups'
import { holdSessionLeave } from '../session-leave-guard'
import { useOpenOtherWorkspace } from '../tabs/use-open-other-workspace'
import { SessionThreadsPanel } from './SessionThreadsPanel'
import { ThreadsIcon } from './ThreadsIcon'
import { useSessionThreads } from './use-session-threads'

export type SessionThreadsController = Pick<
  MobileSessionGroups,
  'route' | 'selection' | 'markdownActions' | 'hostDetails'
>

/** This computer's other threads from inside a session with a side strip: its lowest button, and the
 *  panel it raises. */
export function SessionThreads({ controller }: { controller: SessionThreadsController }) {
  const t = useMobileTranslation()
  const { hostId } = controller.route
  const { requestLeaveSession } = controller.markdownActions
  const openPaneKey = sessionTabPaneKey(controller.selection.activeSessionTab)
  const strip = useSideRailStrip()
  const overKeyboard = useNavRailRoomOverKeyboard() !== null
  const { state } = useHostClient(hostId)
  const { threads, readAt, failed } = useSessionThreads(hostId)
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HostInstance>(null)
  const router = useRouteHandoff()
  const openLauncher = useNativeLauncher(router)
  const openHomeTab = useOpenHomeTab()
  const openWorkspace = useOpenOtherWorkspace(hostId, (leave) =>
    requestLeaveSession(undefined, leave)
  )
  const openThread = ({ entry }: AgentListRow) => {
    if (!holdSessionLeave()) {
      openWorkspace({
        worktreeId: entry.worktreeId,
        name: entry.workspaceName,
        paneKey: entry.agent.paneKey
      })
    }
  }
  const needYou = threads.filter(
    (row) => rowNeedsYou(row) && row.entry.agent.paneKey !== openPaneKey
  )
  const label = t('home.tabs.sessions', 'Threads')
  const count = needYou.length
  const needYouLabel =
    count === 1
      ? t('session.tabBar.needYou_one', '{{count}} needs you', { count })
      : t('session.tabBar.needYou_other', '{{count}} need you', { count })
  if (!strip) {
    return null
  }
  return (
    <>
      {/* Over the keyboard the message being typed has the strip. */}
      {overKeyboard ? null : (
        <NavRailSlot slot="main">
          <NavBarButtonGroup rail>
            <NavBarButton
              ref={buttonRef}
              icon={ThreadsIcon}
              badge={<CountBadge count={count} />}
              accessibilityLabel={count > 0 ? `${label}, ${needYouLabel}` : label}
              onPress={() => setOpen(true)}
            />
          </NavBarButtonGroup>
        </NavRailSlot>
      )}
      <SessionThreadsPanel
        visible={open}
        strip={strip}
        buttonRef={buttonRef}
        threads={threads}
        emptyLine={
          state !== 'connected'
            ? t('bots.items.write.offline', '{{host}} is offline.', {
                host: controller.hostDetails.hostName
              })
            : readAt !== null
              ? t('homeSessions.emptyTitle', 'No threads yet')
              : failed
                ? t('common.loadError.generic', 'Something went wrong. Try again.')
                : null
        }
        openPaneKey={openPaneKey}
        onOpen={(row) => {
          setOpen(false)
          if (row.entry.agent.paneKey !== openPaneKey) {
            openThread(row)
          }
        }}
        onAll={() => {
          setOpen(false)
          requestLeaveSession(undefined, () => openHomeTab('agents'))
        }}
        onNew={() => {
          setOpen(false)
          if (!openLauncher(hostId)) {
            router.push(`/h/${encodeURIComponent(hostId)}/new-workspace`)
          }
        }}
        onClose={() => setOpen(false)}
      />
    </>
  )
}
