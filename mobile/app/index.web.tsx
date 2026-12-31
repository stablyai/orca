import { useEffect, useState } from 'react'
import { HOME_BOT_PINS_KEY, seedHomeBotPins } from '../src/home/bots/home-bot-pins'
import { FEED_PREVIEW_LAYOUT_KEY, seedFeedPreviewLayout } from '../src/home/feed-preview-layout'
import { startLaunchPicture } from '../src/home/launch-picture.web'
import { HomePanes } from '../src/home/HomePanes.web'
import { provideHomePanes, useHasHomePanes } from '../src/layout/use-home-panes.web'
import { MobileHomeScreen } from '../src/home/MobileHomeScreen'
import { HOME_TAB_ORDER_KEY, seedHomeTabOrder } from '../src/home/tabs/home-tab-order'
import { WorkspaceDetailPlaceholder } from '../src/worktree/row-presentation/WorkspaceDetailPlaceholder'
import { readPageStorage } from '../src/mobile-web-shell/bridge/page-storage/page-async-storage'

let seeded = false

/** What the app reads at boot for its own Home. This file can load before the page has its storage. */
function seedHome(): void {
  if (seeded) {
    return
  }
  seeded = true
  const stored = readPageStorage()
  seedFeedPreviewLayout(Promise.resolve(stored[FEED_PREVIEW_LAYOUT_KEY] ?? null))
  seedHomeTabOrder(Promise.resolve(stored[HOME_TAB_ORDER_KEY] ?? null))
  seedHomeBotPins(Promise.resolve(stored[HOME_BOT_PINS_KEY] ?? null))
}

provideHomePanes((screen) => <HomePanes>{screen}</HomePanes>)

/** Home as a page draws it. The native sibling chooses between this page and the app's own copy. */
export default function HomePage() {
  useState(seedHome)
  useEffect(startLaunchPicture, [])
  // Beside the screens it opens, Home is the layout's.
  return useHasHomePanes() ? <WorkspaceDetailPlaceholder /> : <MobileHomeScreen />
}
