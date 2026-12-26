import { memo, useCallback, useLayoutEffect, useMemo, useRef } from 'react'
import { FlatList, Platform, Pressable, Text, View, type ListRenderItemInfo } from 'react-native'
import {
  AgentRowVisibilityContext,
  useAgentListViewability
} from '../../agents/presentation/agent-spinner-visibility'
import { BotFace, type BotFaceState } from '../../bots/avatars/BotFace'
import { mobileBotAvatarSource, type MobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import type { PhoneBot } from '../../bots/core/host-bots-operations'
import { MobileBotAvatar } from '../../bots/avatars/MobileBotAvatar'
import { mobileBotRowActions } from '../../bots/mobile-bot-row-actions'
import { MobileBotFaceStack } from '../../bots/avatars/MobileBotFaceStack'
import { MiddleEllipsisText } from '../../components/text/MiddleEllipsisText'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { triggerMediumImpact } from '../../platform/haptics/haptics'
import { radii, spacing } from '../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useMobileColors } from '../../theme/use-mobile-color-scheme'
import { duplicateHomeBotTitles, normalizeHomeBotTitle } from './home-bot-duplicate-names'
import { sameAvatarSource, sameGroupFaces, type HomeBotGroupFace } from './home-bot-row-stability'
import { homeBotRowSettings, homeBotTakesSettings } from './home-bot-row-settings'
import type { HomeBotRow } from './home-bot-row-views'
import { botFaceState } from './MobileHomeBotFace'

const AVATAR = 54
const RING = 64
const TILE_WIDTH = RING + 4
const TILE_GAP = spacing.md
const TILE_STEP = TILE_WIDTH + TILE_GAP
// Fits a wide tablet row on frame 1 while keeping large bot lists virtualized.
const INITIAL_TILES_TO_RENDER = 10
const TILES_PER_BATCH = 8
const STRIP_WINDOW_SIZE = 3

// Stand-ins never reorder; they only fill in the strip's room.
const PLACEHOLDER_KEYS = ['a', 'b', 'c', 'd', 'e', 'f']

type BotTileFace =
  | { kind: 'group'; faces: readonly HomeBotGroupFace[] }
  | { kind: 'avatar'; avatar: MobileBotAvatarSource }

type BotTileItem = {
  kind: 'bot'
  key: string
  title: string
  /** Computer (or owner, for a shared agent) shown only when another place has the same name. */
  hostLabel: string | null
  state: BotFaceState
  offline: boolean
  takesSettings: boolean
  face: BotTileFace
  /** Fast-path identity markers for bot rows so unchanged bots skip avatar re-parsing. */
  sourceBot?: PhoneBot
  sourceComputerKey?: string
}

type PlaceholderTileItem = {
  kind: 'placeholder'
  key: string
  hidden: boolean
}

type StripItem = BotTileItem | PlaceholderTileItem

type StripState = {
  items: readonly StripItem[]
  hasHostLabel: boolean
}

const EMPTY_STRIP_ITEMS: readonly StripItem[] = []
const EMPTY_STRIP_STATE: StripState = { items: EMPTY_STRIP_ITEMS, hasHostLabel: false }
const SEPARATOR_STYLE = { width: TILE_GAP } as const

function TileSeparator() {
  return <View style={SEPARATOR_STYLE} />
}

const keyOfStripItem = (item: StripItem): string => item.key

const getTileLayout = (data: ArrayLike<StripItem> | null | undefined, index: number) => ({
  length: data && index === data.length - 1 ? TILE_WIDTH : TILE_STEP,
  offset: spacing.lg + TILE_STEP * index,
  index
})

function sameTileFace(prev: BotTileItem, row: HomeBotRow): BotTileFace | null {
  if (row.kind === 'group') {
    return prev.face.kind === 'group' && sameGroupFaces(prev.face.faces, row.faces)
      ? prev.face
      : null
  }
  if (
    row.kind === 'bot' &&
    prev.face.kind === 'avatar' &&
    prev.sourceBot === row.bot &&
    prev.sourceComputerKey === row.computerKey
  ) {
    return prev.face
  }
  const nextAvatar =
    row.kind === 'bot' ? mobileBotAvatarSource(row.bot, row.computerKey) : row.avatar
  return prev.face.kind === 'avatar' && sameAvatarSource(prev.face.avatar, nextAvatar)
    ? prev.face
    : null
}

function makeBotTileItem(
  row: HomeBotRow,
  state: BotFaceState,
  hostLabel: string | null
): BotTileItem {
  const face: BotTileFace =
    row.kind === 'group'
      ? { kind: 'group', faces: row.faces }
      : {
          kind: 'avatar',
          avatar: row.kind === 'bot' ? mobileBotAvatarSource(row.bot, row.computerKey) : row.avatar
        }
  return {
    kind: 'bot',
    key: row.key,
    title: row.title,
    hostLabel,
    state,
    offline: Boolean(row.offline),
    takesSettings: homeBotTakesSettings(row),
    face,
    ...(row.kind === 'bot' ? { sourceBot: row.bot, sourceComputerKey: row.computerKey } : {})
  }
}

/** Projects rows into strip items, keeping unchanged tile and list references across ticks. */
function reconcileStripItems(
  previous: StripState,
  rows: readonly HomeBotRow[],
  askingBotIds: ReadonlySet<string>,
  placeholders: number,
  placeholdersHidden: boolean
): StripState {
  const placeholderCount = Math.max(0, Math.min(placeholders, PLACEHOLDER_KEYS.length))
  const total = rows.length + placeholderCount
  if (total === 0) {
    return EMPTY_STRIP_STATE
  }
  const previousByKey = new Map<string, StripItem>()
  for (const item of previous.items) {
    previousByKey.set(item.key, item)
  }
  const duplicates = duplicateHomeBotTitles(rows)
  let allSameOrder = previous.items.length === total
  let hasHostLabel = false
  const next: StripItem[] = []
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]!
    const state = botFaceState(row, askingBotIds)
    const offline = Boolean(row.offline)
    const hostLabel =
      duplicates !== null && duplicates.has(normalizeHomeBotTitle(row.title))
        ? row.hostLabel.trim() || null
        : null
    if (hostLabel !== null) {
      hasHostLabel = true
    }
    const prior = previousByKey.get(row.key)
    const item =
      prior &&
      prior.kind === 'bot' &&
      prior.title === row.title &&
      prior.hostLabel === hostLabel &&
      prior.state === state &&
      prior.offline === offline &&
      prior.takesSettings === homeBotTakesSettings(row) &&
      sameTileFace(prior, row) !== null
        ? prior
        : makeBotTileItem(row, state, hostLabel)
    next.push(item)
    if (allSameOrder && item !== previous.items[i]) {
      allSameOrder = false
    }
  }
  for (let i = 0; i < placeholderCount; i += 1) {
    const key = `placeholder:${PLACEHOLDER_KEYS[i]!}`
    const prior = previousByKey.get(key)
    const item: PlaceholderTileItem =
      prior && prior.kind === 'placeholder' && prior.hidden === placeholdersHidden
        ? prior
        : { kind: 'placeholder', key, hidden: placeholdersHidden }
    const at = rows.length + i
    next.push(item)
    if (allSameOrder && item !== previous.items[at]) {
      allSameOrder = false
    }
  }
  return allSameOrder ? previous : { items: next, hasHostLabel }
}

/** Feed's top strip: every bot and room, asks first as Home sorts them, each with its state on its avatar. */
export const MobileHomeBotStrip = memo(function MobileHomeBotStrip(props: {
  rows: readonly HomeBotRow[]
  onOpen: (row: HomeBotRow, paneKey?: string) => void
  /** Shows Feed's menu with a bot's settings. */
  onLongPress?: (row: HomeBotRow) => void
  /** Bots not read yet: grey circles keep the strip's room. */
  placeholders: number
  /** Keeps their room without drawing them, so a quick read never flashes them. */
  placeholdersHidden: boolean
  /** Bots with a row in Needs you: only these show the ask. */
  askingBotIds: ReadonlySet<string>
}) {
  const styles = useThemedStyles(stylesSheet)
  const visibility = useAgentListViewability(Platform.OS !== 'web')
  const prevStateRef = useRef<StripState>(EMPTY_STRIP_STATE)
  const rowsByKeyRef = useRef<ReadonlyMap<string, HomeBotRow>>(new Map())
  const onOpenRef = useRef(props.onOpen)
  const onLongPressRef = useRef(props.onLongPress)

  const strip = useMemo(
    () =>
      reconcileStripItems(
        prevStateRef.current,
        props.rows,
        props.askingBotIds,
        props.placeholders,
        props.placeholdersHidden
      ),
    [props.rows, props.askingBotIds, props.placeholders, props.placeholdersHidden]
  )

  useLayoutEffect(() => {
    prevStateRef.current = strip
  }, [strip])

  useLayoutEffect(() => {
    const map = new Map<string, HomeBotRow>()
    for (const row of props.rows) {
      map.set(row.key, row)
    }
    rowsByKeyRef.current = map
  }, [props.rows])

  useLayoutEffect(() => {
    onOpenRef.current = props.onOpen
    onLongPressRef.current = props.onLongPress
  }, [props.onOpen, props.onLongPress])

  const openByKey = useCallback((key: string) => {
    const row = rowsByKeyRef.current.get(key)
    if (row) {
      onOpenRef.current(row)
    }
  }, [])
  const openSettingsByKey = useCallback((key: string) => {
    const row = rowsByKeyRef.current.get(key)
    if (row) {
      homeBotRowSettings(row, true, onOpenRef.current)?.()
    }
  }, [])
  const longPressByKey = useCallback((key: string) => {
    const row = rowsByKeyRef.current.get(key)
    if (row && onLongPressRef.current) {
      triggerMediumImpact()
      onLongPressRef.current(row)
    }
  }, [])

  const renderItem = useCallback(
    ({ item }: ListRenderItemInfo<StripItem>) =>
      item.kind === 'placeholder' ? (
        <PlaceholderTile hidden={item.hidden} />
      ) : (
        <BotTile
          item={item}
          onOpenKey={openByKey}
          onSettingsKey={openSettingsByKey}
          onLongPressKey={longPressByKey}
        />
      ),
    [openByKey, openSettingsByKey, longPressByKey]
  )

  if (strip.items.length === 0) {
    return null
  }

  return (
    <AgentRowVisibilityContext value={visibility.store}>
      <View>
        {strip.hasHostLabel ? (
          // Reserve two-line height strip-wide so late-mounted duplicate tiles don't jump FeedSection while scrolling.
          <View
            pointerEvents="none"
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            aria-hidden
            style={[styles.strip, styles.heightReserve]}
          >
            <View style={styles.slot} />
            <Text style={[styles.name, styles.nameStrong]} numberOfLines={1}>
              {'\u00A0'}
            </Text>
            <Text style={styles.host} numberOfLines={1}>
              {'\u00A0'}
            </Text>
          </View>
        ) : null}
        <FlatList
          horizontal
          data={strip.items}
          keyExtractor={keyOfStripItem}
          renderItem={renderItem}
          ItemSeparatorComponent={TileSeparator}
          getItemLayout={getTileLayout}
          showsHorizontalScrollIndicator={false}
          style={strip.hasHostLabel ? styles.overlayList : undefined}
          contentContainerStyle={styles.strip}
          initialNumToRender={INITIAL_TILES_TO_RENDER}
          maxToRenderPerBatch={TILES_PER_BATCH}
          windowSize={STRIP_WINDOW_SIZE}
          // Avoid Android blanking clipped subviews inside a display:none tab pane on re-show.
          removeClippedSubviews={false}
          {...visibility.listProps}
        />
      </View>
    </AgentRowVisibilityContext>
  )
})

const PlaceholderTile = memo(function PlaceholderTile(props: { hidden: boolean }) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={[styles.tile, props.hidden && styles.hidden]}>
      <View style={styles.slot}>
        <View style={styles.placeholderAvatar} />
      </View>
      <View style={styles.placeholderName} />
    </View>
  )
})

const BotTile = memo(function BotTile(props: {
  item: BotTileItem
  onOpenKey: (key: string) => void
  onSettingsKey: (key: string) => void
  onLongPressKey: (key: string) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const { item, onOpenKey, onSettingsKey, onLongPressKey } = props
  const { state } = item
  const stateWord = {
    ask: t('agents.sections.needsYou', 'Needs you'),
    work: t('agents.sections.working', 'Working'),
    new: t('agents.list.unread', 'Unread'),
    asleep: item.offline ? t('agents.sections.offline', 'Offline') : t('bots.row.paused', 'Paused'),
    idle: null
  }[state]
  const handlePress = useCallback(() => onOpenKey(item.key), [onOpenKey, item.key])
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[item.title, item.hostLabel, stateWord].filter(Boolean).join(', ')}
      // As the Bots tab's rows: its settings in Feed's menu, and as a screen reader action.
      {...mobileBotRowActions(
        undefined,
        `${item.title}, ${t('bots.sheet.settings', 'Settings')}`,
        item.takesSettings ? () => onSettingsKey(item.key) : undefined
      )}
      onPress={handlePress}
      onLongPress={item.takesSettings ? () => onLongPressKey(item.key) : undefined}
      delayLongPress={400}
      style={({ pressed }) => [styles.tile, pressed && styles.pressed]}
    >
      <BotFace state={state} size="strip" visibilityKey={item.key}>
        {(size) =>
          item.face.kind === 'group' ? (
            <MobileBotFaceStack
              faces={item.face.faces}
              slot={size}
              ringColor={colors.groupedPage}
            />
          ) : (
            <MobileBotAvatar avatar={item.face.avatar} size={size} circular />
          )
        }
      </BotFace>
      <Text
        style={[styles.name, (state === 'ask' || state === 'new') && styles.nameStrong]}
        numberOfLines={1}
      >
        {item.title}
      </Text>
      {item.hostLabel ? <MiddleEllipsisText text={item.hostLabel} style={styles.host} /> : null}
    </Pressable>
  )
})

const stylesSheet = themedStyleSheet((colors) => ({
  strip: {
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.sm,
    // Room before Needs you, so the strip and the list read as two things.
    paddingBottom: spacing.lg
  },
  tile: { width: TILE_WIDTH, alignItems: 'center' },
  pressed: { opacity: 0.6 },
  slot: { width: RING, height: RING, alignItems: 'center', justifyContent: 'center' },
  name: {
    fontSize: 12,
    lineHeight: 16,
    marginTop: 5,
    color: colors.textSecondary,
    maxWidth: TILE_WIDTH
  },
  nameStrong: { color: colors.textPrimary, fontWeight: '600' },
  host: {
    fontSize: 11,
    lineHeight: 14,
    color: colors.textMuted,
    width: TILE_WIDTH,
    textAlign: 'center'
  },
  heightReserve: { opacity: 0 },
  overlayList: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  hidden: { opacity: 0 },
  placeholderAvatar: {
    width: AVATAR,
    height: AVATAR,
    borderRadius: radii.pill,
    backgroundColor: colors.translucentFill
  },
  placeholderName: {
    width: 40,
    height: 10,
    marginTop: 8,
    borderRadius: 5,
    backgroundColor: colors.translucentFill
  }
}))
