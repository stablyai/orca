import { useCallback, useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import { StyleSheet, View } from 'react-native'
import { NavBarButtonGroup, RailCapsule } from '../components/nav-bar/NavBarButton'
import { useKeyboardPersistingTaps } from '../platform/keyboard/keyboard-persisting-taps'
import { SideRailButtonContext } from './side-rail-button-size'
import {
  SIDE_RAIL_SLOTS,
  shownClaims,
  type SideRailClaim,
  type SideRailSlot,
  type SideRailStore
} from './side-rail-claims'
import { sideRailLayout, type SideRailStrip } from './side-rail-strip'

const NO_SLOTS: readonly SideRailSlot[] = []

export function SideRailOutlet(props: { store: SideRailStore; strip: SideRailStrip | null }) {
  const { store, strip } = props
  const claims = useSyncExternalStore(store.subscribe, store.read)
  const ground = useSyncExternalStore(store.subscribe, store.readGround)
  // A tap in the strip leaves the field its focus, and so its keyboard, as the page's own bars do.
  const keepsKeyboard = useKeyboardPersistingTaps('always')
  const claimed = SIDE_RAIL_SLOTS.filter((slot) => claims.some((one) => one.slot === slot)).join()
  const layout = useMemo(
    () => (strip ? sideRailLayout(strip, claimed.split(',')) : null),
    [strip, claimed]
  )
  const slots = layout?.slots ?? NO_SLOTS
  const button = useMemo(
    () => ({ size: layout?.buttonSize ?? 0, gap: layout?.buttonGap ?? 0 }),
    [layout]
  )
  useLayoutEffect(() => store.setLayout(slots, button), [store, slots, button])
  if (!strip || !layout) {
    return null
  }
  const shown = shownClaims(claims, slots)
  const side = strip.side === 'right' ? styles.right : styles.left
  return (
    <SideRailButtonContext value={button}>
      {ground === null ? null : (
        <View
          pointerEvents="none"
          style={[styles.ground, side, { width: strip.width, backgroundColor: ground }]}
        />
      )}
      <View
        ref={keepsKeyboard}
        pointerEvents="box-none"
        style={[
          styles.rail,
          side,
          { width: strip.width, top: strip.top, bottom: layout.bottom, gap: layout.groupGap }
        ]}
      >
        {SIDE_RAIL_SLOTS.map((slot) => (
          <Slot
            key={slot}
            slot={slot}
            store={store}
            claims={shown.filter((claim) => claim.slot === slot)}
            margins={layout.margins}
          />
        ))}
      </View>
    </SideRailButtonContext>
  )
}

function Slot({
  slot,
  store,
  claims,
  margins
}: {
  slot: SideRailSlot
  store: SideRailStore
  claims: readonly SideRailClaim[]
  margins: { marginLeft: number; marginRight: number }
}) {
  const host = useCallback(
    (node: unknown) =>
      store.setHost(slot, typeof Element !== 'undefined' && node instanceof Element ? node : null),
    [store, slot]
  )
  const drawn = claims.flatMap((claim) => (claim.node === null ? [] : [claim.node]))
  // The middle stays, empty too, and holds the rest of the rail at its ends.
  const empty = claims.length === 0 && slot !== 'keys'
  return (
    <View
      ref={slot === 'tools' ? undefined : host}
      pointerEvents="box-none"
      style={[
        slot === 'keys' ? styles.keys : styles.slot,
        // The key column the app draws for older pages fills the strip.
        (slot !== 'keys' || drawn.length === 0) && margins,
        empty && styles.empty
      ]}
    >
      {slot !== 'tools' ? (
        drawn
      ) : drawn.length > 0 ? (
        <NavBarButtonGroup rail>{drawn}</NavBarButtonGroup>
      ) : (
        <RailCapsule ref={host} />
      )}
    </View>
  )
}

const styles = StyleSheet.create({
  ground: { position: 'absolute', top: 0, bottom: 0 },
  // Before the page in reading order, over it on screen.
  rail: { position: 'absolute', zIndex: 1 },
  right: { right: 0 },
  left: { left: 0 },
  slot: { alignItems: 'center' },
  keys: { flex: 1, minHeight: 0 },
  empty: { display: 'none' }
})
