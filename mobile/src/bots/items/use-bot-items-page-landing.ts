import { useLayoutEffect, useRef, useState } from 'react'
import { useBackClaim } from '../../navigation/use-back-claim'
import {
  useOptionPager,
  type OptionPagerControls
} from '../../components/bottom-drawer/BottomDrawer'
import type { BotSettingsTarget } from '../settings/MobileBotSettingsRoot'

export type BotPanelOpen =
  | { tab: 'items' }
  /** `only`: opened from outside the bot (Activity), so leaving the page leaves the bot too.
   *  `fromChat`: opened from the bot's own chat, so the item's Back returns there, not to the list. */
  | { item: string; only?: true; fromChat?: true }
  | { access: string; only?: true }
  /** Settings, on one of its pages or its list. `only`: opened from a chat, so Back on that page
   *  returns there. `fromChat`: a bot row's menu opened it over the bot's chat, so its Back returns
   *  there, not to the list. */
  | { settings: BotSettingsTarget | undefined; only?: true; fromChat?: true }
  | { automation: string }

type LandingPage = 'access' | 'settings' | `item:${string}` | `automation:${string}`

/** Whether `open` shows one page with no list behind it: from outside the bot, or an item its chat
 *  opened, unless the panel is docked beside that chat, which is still on show. */
export function isDirectBotPanelOpen(open: BotPanelOpen, docked: boolean): boolean {
  return Boolean(('only' in open && open.only) || ('fromChat' in open && open.fromChat && !docked))
}

/** The panel's pager; a `direct` page's Back leaves the panel, with no list to go back to. */
export function useBotPanelPager(direct: boolean, onClose: () => void) {
  const pages = useOptionPager<LandingPage>()
  return direct ? { ...pages, close: onClose } : pages
}

/** Each open lands where it was asked: the list, or a page pushed over it. The first is already sliding
 *  in as the Items page's own push, so it shows in place before paint; a later one (docked) slides. An
 *  access request's page opens once its request is read. System Back and the edge swipe pop one page.
 *  Each Settings open mounts it afresh, on the page asked for. */
export function useBotItemsPageLanding(
  open: BotPanelOpen,
  pager: OptionPagerControls<LandingPage>
) {
  const [settings, setSettings] = useState<{ at?: BotSettingsTarget; opens: number }>({ opens: 0 })
  // Settings opens on its list, then on the page asked for a commit later: that page's Back claim is
  // then newer than the pager's below, so Back leaves it first.
  const [settingsAt, setSettingsAt] = useState<BotSettingsTarget>()
  const startSettings = (at: BotSettingsTarget | undefined) => {
    setSettingsAt(at)
    setSettings((current) => ({ opens: current.opens + 1 }))
  }
  useLayoutEffect(() => {
    if (pager.page === 'settings' && settingsAt !== undefined) {
      setSettingsAt(undefined)
      setSettings((current) => ({ at: settingsAt, opens: current.opens + 1 }))
    }
  }, [pager.page, settingsAt])

  // Each Settings open starts as it is asked for, before the pager moves to it.
  const [started, setStarted] = useState<BotPanelOpen | null>(null)
  if (open !== started) {
    setStarted(open)
    if ('settings' in open) {
      startSettings(open.settings)
    }
  }
  const { open: openPage, show: showPage, forget } = pager
  const landed = useRef(false)
  useLayoutEffect(() => {
    const land = landed.current ? openPage : showPage
    landed.current = true
    if ('item' in open) {
      land(`item:${open.item}`)
    } else if ('access' in open && open.only) {
      showPage('access')
    } else if ('settings' in open) {
      land('settings')
    } else if ('automation' in open) {
      land(`automation:${open.automation}`)
    } else if (!('access' in open)) {
      forget()
    }
  }, [open, openPage, showPage, forget])
  // Claimed while a page shows, so it is newer than the route's own Back and the Files tab's.
  useBackClaim(
    pager.page
      ? () => {
          pager.close()
          return true
        }
      : null
  )
  return {
    settings,
    /** The gear, or a Needs you row that names a connector. */
    showSettings: (at: BotSettingsTarget | undefined) => {
      startSettings(at)
      pager.open('settings')
    }
  }
}
