import { useEffect, useEffectEvent, useRef, type ReactNode } from 'react'
import { ChevronDown, ChevronUp } from 'lucide-react-native'
import { StyleSheet, Text, View } from 'react-native'
import { useSegments } from 'expo-router'
import type { ActivityBotRow } from '../activity/activity-entries'
import { botHomeWorktreeId } from '../bots/core/host-bots-read'
import { asNavBarButton, NavBarButton, NavBarButtonGroup } from '../components/nav-bar/NavBarButton'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { NavRailSlot } from '../layout/nav-rail'
import {
  openUnasked,
  setStepping,
  shownBeside,
  useHasBeside,
  useOpensBeside,
  useShownBeside,
  type Beside
} from '../navigation/open-beside'
import { isHomeInView } from '../navigation/restore/launch-place-session'
import { useAppScreenFocused } from '../navigation/use-app-screen-focus'
import { type } from '../theme/mobile-theme'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import type { FeedAsk } from './use-feed-asks'

/** Between the arrows, inside their capsule. */
const Count = asNavBarButton(function Count({ children }: { children: ReactNode }) {
  return <View style={styles.count}>{children}</View>
})

// A chat on a computer that dropped only says so.
const canOpen = (ask: FeedAsk): boolean => ask.kind !== 'agent' || !ask.row.offline

const LED_ON = /^(files|source-control|review|agent-history|tasks|automations|mcp)$/

/** Whether this ask's chat, or its bot, is what stands beside Feed. */
export function isAskBeside(ask: FeedAsk, beside: Beside | null): boolean {
  return ask.kind === 'agent'
    ? beside?.hostId === ask.row.hostId &&
        beside.targetId === ask.row.entry.worktreeId &&
        beside.paneKey === ask.row.entry.agent.paneKey
    : isBotBeside(ask.bot, beside)
}

/** Whether this bot is, on whichever of its asks. */
export const isBotBeside = (bot: ActivityBotRow, beside: Beside | null): boolean =>
  beside?.hostId === bot.pairedHostId && beside.targetId === botHomeWorktreeId(bot.bot)

/** On an opened iPhone Duo: the first thing that needs you opens beside Feed by itself, and the side strip steps through the rest. */
export function FeedAskSteps({
  asks,
  active,
  ready,
  opened,
  onOpen
}: {
  asks: readonly FeedAsk[]
  /** Feed is the tab in view. */
  active: boolean
  /** Every computer that answers has said what waits there. */
  ready: boolean
  /** The ask last opened, for the bots, whose asks all stand beside Feed as the bot. */
  opened: string | null
  onOpen: (ask: FeedAsk) => void
}) {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const opensBeside = useOpensBeside()
  const hasBeside = useHasBeside()
  const beside = useShownBeside()
  const focused = useAppScreenFocused()
  const first = asks.find(canOpen)
  // Once each time the phone is opened, when Feed is first in view and only for what waits then; never while Feed is up, or after Back.
  const settled = useRef(false)
  const attempt = useRef(0)
  const open = useEffectEvent((key: string) => {
    // It may have been answered or have run out meanwhile.
    const ask = asks.find((one) => one.key === key && canOpen(one))
    if (ask && opensBeside && active && focused && shownBeside() === null) {
      openUnasked(() => onOpen(ask))
    }
  })
  useEffect(() => {
    if (!opensBeside || hasBeside) {
      // What was asked for since comes before the one on its way.
      attempt.current += 1
      settled.current = opensBeside
    } else if (active && focused && !settled.current) {
      settled.current = first !== undefined || ready
      if (first) {
        const mine = ++attempt.current
        void isHomeInView('feed').then(
          (inView) => inView && mine === attempt.current && open(first.key)
        )
      }
    }
  }, [active, first, focused, hasBeside, opensBeside, ready])
  // A screen that led on, to a file or the changes, has its own Back and tools there.
  const segments: string[] = useSegments()
  const steps = opensBeside && active && asks.length > 0 && !LED_ON.test(segments[2] ?? '')
  useEffect(() => {
    setStepping(steps)
    return () => setStepping(false)
  }, [steps])
  if (!steps) {
    return null
  }
  const shown = asks.filter((ask) => isAskBeside(ask, beside))
  // A bot stands beside Feed for all its asks, so once the opened one is answered none of the others is the one in view.
  const current =
    shown.find((ask) => ask.key === opened) ??
    shown.find((ask) => ask.kind === 'agent' || opened === null)
  const at = current ? asks.indexOf(current) : -1
  const before = asks.slice(0, Math.max(at, 0)).findLast(canOpen)
  const after = asks.slice(at + 1).find(canOpen)
  return (
    <NavRailSlot slot="steps">
      <NavBarButtonGroup rail>
        <NavBarButton
          icon={ChevronUp}
          accessibilityLabel={t('home.feed.previousAsk', 'Previous one that needs you')}
          disabled={!before}
          onPress={() => before && onOpen(before)}
        />
        <Count>
          <Text
            style={[type.meta, { color: colors.textSecondary }]}
            numberOfLines={1}
            maxFontSizeMultiplier={1}
          >
            {at === -1
              ? asks.length
              : t('home.feed.askPosition', '{{at}} of {{count}}', {
                  at: at + 1,
                  count: asks.length
                })}
          </Text>
        </Count>
        <NavBarButton
          icon={ChevronDown}
          accessibilityLabel={t('home.feed.nextAsk', 'Next one that needs you')}
          disabled={!after}
          onPress={() => after && onOpen(after)}
        />
      </NavBarButtonGroup>
    </NavRailSlot>
  )
}

const styles = StyleSheet.create({
  count: { height: 16, alignItems: 'center', justifyContent: 'center' }
})
