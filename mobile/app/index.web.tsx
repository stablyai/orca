import { useEffect, useState } from 'react'
import { HOME_BOT_PINS_KEY, seedHomeBotPins } from '../src/home/bots/home-bot-pins'
import { startLaunchPicture } from '../src/home/launch-picture.web'
import { MobileHomeScreen } from '../src/home/MobileHomeScreen'
import { HOME_TAB_ORDER_KEY, HOME_USE_KEY, seedHomeTabOrder } from '../src/home/tabs/home-tab-order'
import { readPageStorage } from '../src/mobile-web-shell/bridge/page-storage/page-async-storage'

let seeded = false

/** What the app reads at boot for its own Home. This file can load before the page has its storage. */
function seedHome(): void {
  if (seeded) {
    return
  }
  seeded = true
  const stored = readPageStorage()
  seedHomeTabOrder(
    Promise.resolve(stored[HOME_TAB_ORDER_KEY] ?? null),
    Promise.resolve(stored[HOME_USE_KEY] ?? null)
  )
  seedHomeBotPins(Promise.resolve(stored[HOME_BOT_PINS_KEY] ?? null))
}

/** Home as a page draws it. The native sibling chooses between this page and the app's own copy. */
export default function HomePage() {
  useState(seedHome)
  useEffect(startLaunchPicture, [])
  return <MobileHomeScreen />
}
