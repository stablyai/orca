import { useContext, useMemo, useState, useSyncExternalStore } from 'react'
import { ScrollView, View, useWindowDimensions } from 'react-native'
import type { AccountsSnapshot } from '../accounts/accounts-snapshot'
import { BottomDrawerModalHost } from '../components/bottom-drawer/bottom-drawer-modal-host'
import { MobileEdgeFade } from '../components/list/MobileEdgeFade'
import { useAccountsSnapshot } from '../composer-usage/accounts-snapshot-store'
import { ComposerUsageSheet } from '../composer-usage/ComposerUsageSheet'
import { useResetCountdownNow } from '../composer-usage/use-reset-countdown-now'
import { spacing } from '../theme/mobile-theme'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { useHostClient } from '../transport/connection/host-client-hooks'
import {
  DUO_RAIL_CONTROL_SIZE,
  DUO_STATUS_RING_DIAMETER,
  duoStatusGlyphMidX
} from '../layout/duo-status-row'
import { useReservedRegions } from '../layout/reserved-regions'
import { useSideRailContent, useSideRailStrip } from '../layout/side-rail'
import type { BridgeSideStripFree } from '../mobile-web-shell/bridge/page-geometry/bridge-side-strip-cover'
import type { SideRailStrip } from '../layout/side-rail-strip'
import { RailBotItemsSheet } from './RailBotItemsSheet'
import { RailItemsButton } from './RailItemsButton'
import type { RailBotsSource } from './rail-bot-targets'
import { useHostRailBotsSource } from './use-host-rail-bots'
import { listRailUsage, railRingCenter } from './rail-usage-model'
import { RailUsageRing } from './RailUsageRing'
import { RailBandAtStripTopContext, RailUsageSpan } from './RailUsageSpan'
import { railRingStackFit } from './rail-ring-stack-fit'

/** The percent label below a ring hangs this far past its bottom edge (4.25pt, rounded up). */
const RING_LABEL_OVERHANG = 5
/** Extra gap below the solid circular Items button to match the blank descender under ring percent digits. */
const LEADING_VISUAL_SLACK = 3
// Tighter than the resting gap so five rings still fit above one jump arrow in the Duo column.
const MIN_RING_GAP = 6
const CUT_FADE = spacing.md
/**
 * How far the reported status column runs below the Wi-Fi ring's page dots (iOS 27.1 simulator).
 * iOS reports no frame for what the column draws, so these are calibrated, not measured.
 */
const STATUS_COLUMN_SLACK_FOLDED = 23
const STATUS_COLUMN_SLACK_UNFOLDED = 26
/**
 * Kept below the dots on top of the column gap: a Focus icon above the clock pushes the
 * dots ~10pt into the slack, leaving the same gap as between rings.
 */
const FOCUS_ROW_MARGIN = 13

/** The rings in a rail of their own (a tablet's), sized for its larger screen. */
export const STANDALONE_RING_DIAMETER = 60
const COMPACT_RING_DIAMETER = 40
const COMPACT_ITEMS_SIZE = 40

type RailOverlayState = {
  itemsOpen: boolean
  selected: string | null
  shown: string | null
}

type RailOverlayStore = {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => RailOverlayState
  setItemsOpen: (open: boolean) => void
  setSelected: (provider: string | null) => void
  openProvider: (provider: string) => void
}

function createRailOverlayStore(): RailOverlayStore {
  let state: RailOverlayState = { itemsOpen: false, selected: null, shown: null }
  const listeners = new Set<() => void>()
  const publish = (next: RailOverlayState): void => {
    state = next
    for (const listener of listeners) {
      listener()
    }
  }
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    getSnapshot: () => state,
    setItemsOpen: (itemsOpen) => {
      if (itemsOpen !== state.itemsOpen) {
        publish({ ...state, itemsOpen })
      }
    },
    setSelected: (selected) => {
      if (selected !== state.selected) {
        publish({ ...state, selected })
      }
    },
    openProvider: (provider) => publish({ ...state, shown: provider, selected: provider })
  }
}

const noopSubscribe = (): (() => void) => () => undefined
const noOverlay = (): null => null

function useRailOverlay(store: RailOverlayStore | null): RailOverlayState | null {
  return useSyncExternalStore(
    store?.subscribe ?? noopSubscribe,
    store?.getSnapshot ?? noOverlay,
    store?.getSnapshot ?? noOverlay
  )
}

/** Sheets for a docked rail. They stay mounted when the column leaves the strip. */
function RailOverlaySheets({
  snapshot,
  bots,
  store
}: {
  snapshot: AccountsSnapshot | null
  bots: RailBotsSource | null
  store: RailOverlayStore
}): React.JSX.Element {
  const overlay = useRailOverlay(store)
  const usages = listRailUsage(snapshot)
  const shown = overlay?.shown
  const sheetUsage = usages.find((usage) => usage.provider === shown) ?? usages[0] ?? null
  return (
    <>
      {sheetUsage ? (
        <BottomDrawerModalHost>
          <ComposerUsageSheet
            visible={overlay?.selected != null}
            onClose={() => store.setSelected(null)}
            usage={sheetUsage}
            snapshot={snapshot}
            spanSideStrip
          />
        </BottomDrawerModalHost>
      ) : null}
      {bots ? (
        <RailBotItemsSheet
          visible={overlay?.itemsOpen === true}
          onClose={() => store.setItemsOpen(false)}
          bots={bots}
        />
      ) : null}
    </>
  )
}

function DockedRailColumn({
  hostId,
  room,
  store
}: {
  hostId: string
  room: 'whole' | BridgeSideStripFree
  store: RailOverlayStore
}): React.JSX.Element {
  const { client } = useHostClient(hostId)
  const snapshot = useAccountsSnapshot(client)
  const bots = useHostRailBotsSource(hostId)
  const stack = <RailUsageStack snapshot={snapshot} bots={bots} overlay={store} />
  if (room === 'whole') {
    return stack
  }
  return <RailUsageSpan span={room}>{stack}</RailUsageSpan>
}

/**
 * Duo rail column plus its sheets. The column leaves the strip when a chat reports no free span
 * (the keyboard). The sheets stay here, so a reply in the Items sheet does not close the item.
 */
export function ShellHostRail({
  hostId,
  room
}: {
  hostId: string
  room: 'whole' | BridgeSideStripFree | null
}): React.JSX.Element {
  const [store] = useState(() => createRailOverlayStore())
  const { client } = useHostClient(hostId)
  const snapshot = useAccountsSnapshot(client)
  const bots = useHostRailBotsSource(hostId)
  // A fresh span object each report must not remount the column; only a real move does.
  const spanTop = room !== null && room !== 'whole' ? room.top : 0
  const spanBottom = room !== null && room !== 'whole' ? room.bottom : 0
  const roomKind = room === null ? 'none' : room === 'whole' ? 'whole' : 'span'
  const node = useMemo(() => {
    if (roomKind === 'none') {
      return null
    }
    const columnRoom = roomKind === 'whole' ? 'whole' : { top: spanTop, bottom: spanBottom }
    return <DockedRailColumn hostId={hostId} room={columnRoom} store={store} />
  }, [roomKind, spanTop, spanBottom, hostId, store])
  useSideRailContent(node)
  return <RailOverlaySheets snapshot={snapshot} bots={bots} store={store} />
}

/** The host's usage rings and Items button for the Duo side rail; empty until it reports a provider. */
export function HostRailUsageStack({ hostId }: { hostId: string }): React.JSX.Element | null {
  const { client } = useHostClient(hostId)
  const snapshot = useAccountsSnapshot(client)
  const bots = useHostRailBotsSource(hostId)
  return <RailUsageStack snapshot={snapshot} bots={bots} />
}

/** The rings' axis: the status glyph's, so each ring sits under it. */
function useRailRingCenter(strip: SideRailStrip | null): number {
  const { width, height } = useWindowDimensions()
  const { occlusions } = useReservedRegions()
  if (strip === null) {
    return 0
  }
  return railRingCenter({
    strip,
    windowWidth: width,
    glyphMidX: duoStatusGlyphMidX({ windowWidth: width, windowHeight: height, strip, occlusions })
  })
}

/** How far a stack at the strip's top rises into the column's slack: one gap plus margin under the dots. */
function useStatusColumnLift(atStripTop: boolean): number {
  const { hasFoldDivision } = useReservedRegions()
  if (!atStripTop) {
    return 0
  }
  const slack = hasFoldDivision ? STATUS_COLUMN_SLACK_UNFOLDED : STATUS_COLUMN_SLACK_FOLDED
  return slack - FOCUS_ROW_MARGIN
}

/** A scrolling column of usage rings with an optional Items button above them; a tap opens that provider. */
export function RailUsageStack({
  snapshot,
  bots = null,
  layout = 'duo',
  overlay = null
}: {
  snapshot: AccountsSnapshot | null
  /** Bots reachable from the Items button above the rings; omit to show rings only. */
  bots?: RailBotsSource | null
  layout?: 'duo' | 'tablet' | 'compact'
  overlay?: RailOverlayStore | null
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const usages = listRailUsage(snapshot)
  // Ticks at each ring's next label change, like the composer bar, so the two flip together.
  const now = useResetCountdownNow(
    usages.flatMap((usage) => usage.windows.flatMap((entry) => entry.window.resetsAt ?? []))
  )
  const [localSelected, setLocalSelected] = useState<string | null>(null)
  // Kept after close so the sheet slides out still showing what it showed.
  const [localShown, setLocalShown] = useState<string | null>(null)
  const [localItemsOpen, setLocalItemsOpen] = useState(false)
  const overlayState = useRailOverlay(overlay)
  const selected = overlayState ? overlayState.selected : localSelected
  const shown = overlayState ? overlayState.shown : localShown
  const itemsOpen = overlayState ? overlayState.itemsOpen : localItemsOpen
  const setSelected = overlay ? overlay.setSelected : setLocalSelected
  const setItemsOpen = overlay ? overlay.setItemsOpen : setLocalItemsOpen
  const strip = useSideRailStrip()
  const center = useRailRingCenter(strip)
  // The band the rail gives the stack; a chat's composer can leave less than the whole column.
  const [room, setRoom] = useState<number | null>(null)
  const standalone = layout !== 'duo'
  const compact = layout === 'compact'
  // App-owned rails have no status column to rise into.
  const atStripTop = useContext(RailBandAtStripTopContext) && !standalone
  const lift = useStatusColumnLift(atStripTop)
  const hasItems = bots !== null
  const fit = railRingStackFit({
    count: standalone ? 0 : usages.length,
    room,
    ring: DUO_STATUS_RING_DIAMETER,
    overhang: RING_LABEL_OVERHANG,
    gap: COLUMN_GAP,
    minGap: MIN_RING_GAP,
    paddingTop: COLUMN_PADDING_TOP,
    paddingBottom: COLUMN_PADDING_BOTTOM,
    peek: CUT_FADE,
    // Under the status glyph the top gap stays put. Below Back it tightens with the rings.
    tightenTop: !standalone && !atStripTop,
    leadingHeight: !standalone && hasItems ? DUO_STATUS_RING_DIAMETER + LEADING_VISUAL_SLACK : 0,
    minRing: DUO_STATUS_RING_DIAMETER * 0.75
  })
  const diameter = standalone
    ? compact
      ? COMPACT_RING_DIAMETER
      : STANDALONE_RING_DIAMETER
    : (fit.diameter ?? DUO_STATUS_RING_DIAMETER)
  if ((usages.length === 0 && !(compact && hasItems)) || (strip === null && !standalone)) {
    return null
  }
  const sheetUsage = usages.find((usage) => usage.provider === shown) ?? usages[0]
  const open = (provider: string): void => {
    if (overlay) {
      overlay.openProvider(provider)
      return
    }
    setLocalShown(provider)
    setLocalSelected(provider)
  }
  return (
    <>
      <View
        style={[styles.scroll, standalone && styles.standaloneRoot, { marginTop: -lift }]}
        onLayout={(event) => setRoom(event.nativeEvent.layout.height)}
      >
        {bots ? (
          <View
            style={[
              styles.leading,
              standalone
                ? styles.leadingStandalone
                : {
                    paddingLeft: center - DUO_STATUS_RING_DIAMETER / 2,
                    paddingTop: fit.paddingTop,
                    paddingBottom: fit.clearGap + LEADING_VISUAL_SLACK
                  }
            ]}
          >
            <RailItemsButton
              size={
                compact
                  ? COMPACT_ITEMS_SIZE
                  : standalone
                    ? DUO_RAIL_CONTROL_SIZE
                    : DUO_STATUS_RING_DIAMETER
              }
              needsYou={bots.needsYou}
              active={itemsOpen}
              onPress={() => setItemsOpen(true)}
            />
          </View>
        ) : null}
        <View style={styles.ringsWrap}>
          <ScrollView
            style={fit.height === null ? styles.scroll : { flexGrow: 0, height: fit.height }}
            contentContainerStyle={[
              styles.column,
              standalone
                ? styles.centered
                : {
                    paddingLeft: center - diameter / 2,
                    paddingTop: fit.paddingTop,
                    gap: fit.gap,
                    paddingBottom: fit.paddingBottom
                  },
              hasItems && styles.columnAfterLeading
            ]}
            showsVerticalScrollIndicator={false}
            // Shown in part, the stack rests on whole rings.
            snapToInterval={fit.height === null ? undefined : fit.pitch}
            decelerationRate={fit.height === null ? undefined : 'fast'}
            testID="rail-usage-stack"
          >
            {usages.map((usage) => (
              <RailUsageRing
                key={usage.provider}
                usage={usage}
                now={now}
                diameter={diameter}
                onPress={() => open(usage.provider)}
              />
            ))}
          </ScrollView>
          {fit.height === null ? null : (
            <View style={[styles.cut, { top: fit.height - CUT_FADE }]} pointerEvents="none">
              <MobileEdgeFade edge="bottom" size={CUT_FADE} color={colors.bgBase} />
            </View>
          )}
        </View>
      </View>
      {!overlay && sheetUsage ? (
        <BottomDrawerModalHost>
          <ComposerUsageSheet
            visible={selected !== null}
            onClose={() => setSelected(null)}
            usage={sheetUsage}
            snapshot={snapshot}
            spanSideStrip={!standalone}
          />
        </BottomDrawerModalHost>
      ) : null}
      {overlay || !bots ? null : (
        <RailBotItemsSheet visible={itemsOpen} onClose={() => setItemsOpen(false)} bots={bots} />
      )}
    </>
  )
}

const COLUMN_GAP = spacing.md
const COLUMN_PADDING_TOP = spacing.md
const COLUMN_PADDING_BOTTOM = spacing.lg

const stylesSheet = themedStyleSheet(() => ({
  scroll: {
    flex: 1
  },
  standaloneRoot: {
    alignSelf: 'stretch'
  },
  leading: {
    alignItems: 'flex-start'
  },
  leadingStandalone: {
    alignItems: 'center',
    paddingTop: COLUMN_PADDING_TOP,
    paddingBottom: COLUMN_GAP
  },
  ringsWrap: {
    flex: 1
  },
  // Every ring starts at the same inset, so all share the status glyph's axis; the padding is set inline.
  column: {
    alignItems: 'flex-start',
    paddingTop: COLUMN_PADDING_TOP
  },
  columnAfterLeading: {
    paddingTop: 0
  },
  centered: {
    alignItems: 'center',
    gap: spacing.lg,
    paddingBottom: COLUMN_PADDING_BOTTOM
  },
  cut: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: CUT_FADE
  }
}))
