import { useSyncExternalStore, type ReactNode } from 'react'
import { StyleSheet, View } from 'react-native'
import { createListenerSet } from '../../../src/shared/collections/listener-set'
import type { SideRailStrip } from './side-rail-strip'

/** One screen's claim on the strip; each screen holds its own. */
type SideRailOwner = symbol

type RailContent = { owner: SideRailOwner; node: ReactNode }

export function createSideRailStore() {
  let content: RailContent | null = null
  const listeners = createListenerSet()
  return {
    read: () => content,
    subscribe: listeners.subscribe,
    show: (owner: SideRailOwner, node: ReactNode) => {
      content = { owner, node }
      listeners.notify()
    },
    // Only the screen that showed it takes it down, so a screen leaving never hides its successor's.
    hide: (owner: SideRailOwner) => {
      if (content?.owner === owner) {
        content = null
        listeners.notify()
      }
    }
  }
}

export type SideRailStore = ReturnType<typeof createSideRailStore>

export function SideRailOutlet(props: { store: SideRailStore; strip: SideRailStrip | null }) {
  const { store, strip } = props
  const content = useSyncExternalStore(store.subscribe, store.read)
  if (!strip || !content) {
    return null
  }
  return (
    <View
      style={[
        styles.outlet,
        { width: strip.width, top: strip.top, bottom: strip.bottom },
        strip.side === 'right' ? { right: 0 } : { left: 0 }
      ]}
    >
      {content.node}
    </View>
  )
}

const styles = StyleSheet.create({
  outlet: { position: 'absolute' }
})
