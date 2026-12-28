import { useEffect } from 'react'
import { HOME_BOT_PINS_KEY, seedHomeBotPins } from '../src/home/bots/home-bot-pins'
import { FEED_PREVIEW_LAYOUT_KEY, seedFeedPreviewLayout } from '../src/home/feed-preview-layout'
import { startLaunchPicture } from '../src/home/launch-picture.web'
import { MobileHomeScreen } from '../src/home/MobileHomeScreen'
import { HOME_TAB_ORDER_KEY, seedHomeTabOrder } from '../src/home/tabs/home-tab-order'
import { readPageStorage } from '../src/mobile-web-shell/bridge/page-storage/page-async-storage'

// What the app reads at boot for its own Home. This runs once the page has its storage and before it draws.
const stored = readPageStorage()
seedFeedPreviewLayout(Promise.resolve(stored[FEED_PREVIEW_LAYOUT_KEY] ?? null))
seedHomeTabOrder(Promise.resolve(stored[HOME_TAB_ORDER_KEY] ?? null))
seedHomeBotPins(Promise.resolve(stored[HOME_BOT_PINS_KEY] ?? null))

/** Home as a page draws it. The native sibling chooses between this page and the app's own copy. */
export default function HomePage() {
  useEffect(startLaunchPicture, [])
  return <MobileHomeScreen />
}
