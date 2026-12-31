import { useCallback, useContext, useLayoutEffect, type ReactNode } from 'react'
import { useWindowDimensions } from 'react-native'
import { usePathname, useRouter, type Href } from 'expo-router'
import { HostSidebarShownContext } from '../layout/host-sidebar-reveal'
import { PanesFrame } from '../layout/PanesFrame.web'
import { getResponsiveLayoutMetrics } from '../layout/responsive-layout-metrics'
import { BesideListContext, setOpensBeside } from '../navigation/open-beside.web'
import { usePageBridgeClient } from '../transport/connection/client-context.web'
import AppearanceSettingsScreen from './appearance-settings-screen'
import SettingsHomeScreen from './screens/settings-home'
import { OpenSettingsPageContext } from './open-settings-page'
import { isSettingsPage, SETTINGS_PATH } from './settings-pages'

/** Settings on an iPhone Duo: opened, its list stands beside the page chosen in it. */
export function SettingsPanes({ children }: { children: ReactNode }) {
  const { width, height } = useWindowDimensions()
  const router = useRouter()
  const pathname = usePathname()
  const client = usePageBridgeClient()
  const wide = getResponsiveLayoutMetrics(width, height).isWideLayout
  const atList = pathname === SETTINGS_PATH
  const open = useCallback(
    (href: Href) => {
      if (atList) {
        router.push(href)
      } else {
        if (router.canDismiss()) {
          router.dismissAll()
        }
        router.replace(href)
      }
    },
    [atList, router]
  )
  // Back on the list leaves Settings, whatever was opened beside it.
  const leave = useCallback(() => {
    if (!client.notifyNavigateBack()) {
      router.back()
    }
  }, [client, router])
  useLayoutEffect(() => {
    if (!wide) {
      return
    }
    setOpensBeside(open, isSettingsPage)
    return () => setOpensBeside(null)
  }, [wide, open])
  return (
    <PanesFrame
      wide={wide}
      atList={atList}
      list={
        <OpenSettingsPageContext value={wide ? (atList ? FIRST_PAGE : pathname) : null}>
          <SettingsHomeScreen onBack={leave} />
        </OpenSettingsPageContext>
      }
    >
      <BesideListContext value={SETTINGS_PATH}>{children}</BesideListContext>
    </PanesFrame>
  )
}

const FIRST_PAGE = '/appearance-settings'

/** Before a page is chosen the wide side shows the first one people come for; a closed phone keeps the list. */
export function NothingChosen() {
  return useContext(HostSidebarShownContext) ? <AppearanceSettingsScreen /> : null
}
